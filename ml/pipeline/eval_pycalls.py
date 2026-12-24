"""Measure the Python call check (rule py-arg-count) against Python itself.

An independent oracle, written here on Python's own ast and inspect modules,
decides each case. It never runs the reviewed code: it reads the call and the
definition with ast, finds which definition the called name refers to by
counting every binding of that name in each scope (Python's LEGB rules, class
bodies hidden from methods, global and nonlocal), then compiles an empty stub
with the same parameters and asks inspect.Signature.bind whether the call's
shape raises TypeError.

1. Findings on real code: every py-arg-count finding is judged real (Python
   would raise TypeError), false (Python would accept the call) or unresolved
   (the oracle cannot tell which definition the name refers to).
2. Recall on injected bugs: calls the oracle resolves and accepts get one
   change (an extra argument, an unknown keyword, a parameter passed twice,
   or the last argument removed). A change is kept only if the oracle confirms
   it now raises TypeError.

Both engines are measured: the current docs/ and the one on a git ref
(default main), so the change is visible.

    ml/.venv/bin/python ml/pipeline/eval_pycalls.py [--base main]
"""
from __future__ import annotations

import argparse
import ast
import collections
import inspect
import json
import random
import subprocess
import sys
import tarfile
import tempfile
import io
from pathlib import Path

HERE = Path(__file__).parent
ROOT = HERE.parents[1]
RAW = ROOT / "ml" / "data" / "raw"
SITE = Path(next(p for p in sys.path if p.endswith("site-packages") and ".venv" in p))
PY_PROJECTS = ["pip", "_pytest", "pluggy", "pygments", "joblib", "narwhals", "packaging", "sklearn", "scipy", "numpy"]
SCOPES = (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda, ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)
COMPS = (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)
rng = random.Random(351)


# ------------------------------------------------------------------ oracle
class Scope:
    def __init__(self, node, parent):
        self.node, self.parent = node, parent
        self.bindings = collections.defaultdict(list)
        self.globals, self.nonlocals = set(), set()


class Index:
    """Scopes and bindings of one module, built from ast."""

    def __init__(self, tree: ast.Module):
        self.tree = tree
        self.scope_of: dict[ast.AST, Scope] = {}
        self.module = Scope(tree, None)
        self.global_names, self.nonlocal_names = set(), set()
        self.dynamic = False
        self.self_attrs = set()
        self.inner_of_def = {}
        self._visit_body(tree, self.module)

    def _bind(self, scope, name, node):
        scope.bindings[name].append(node)

    def _visit_body(self, node, scope):
        for child in ast.iter_child_nodes(node):
            self._visit(child, scope)

    def _visit(self, node, scope):
        self.scope_of[node] = scope
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            if not isinstance(node, ast.Lambda):
                self._bind(scope, node.name, node)
                for d in node.decorator_list:
                    self._visit(d, scope)
                if node.returns:
                    self._visit(node.returns, scope)
            for d in node.args.defaults + [d for d in node.args.kw_defaults if d]:
                self._visit(d, scope)
            inner = Scope(node, scope)
            self.scope_of[node] = scope
            a = node.args
            for arg in a.posonlyargs + a.args + a.kwonlyargs + [x for x in (a.vararg, a.kwarg) if x]:
                self._bind(inner, arg.arg, arg)
            self.inner_of_def[node] = inner
            body = node.body if isinstance(node.body, list) else [node.body]
            for child in body:
                self._visit(child, inner)
            return
        if isinstance(node, ast.ClassDef):
            self._bind(scope, node.name, node)
            for d in node.decorator_list + node.bases + [k.value for k in node.keywords]:
                self._visit(d, scope)
            inner = Scope(node, scope)
            self.inner_of_def[node] = inner
            for child in node.body:
                self._visit(child, inner)
            return
        if isinstance(node, COMPS):
            inner = Scope(node, scope)
            gens = node.generators
            self._visit(gens[0].iter, scope)
            for k, g in enumerate(gens):
                self._visit_target(g.target, inner)
                if k:
                    self._visit(g.iter, inner)
                for cond in g.ifs:
                    self._visit(cond, inner)
            for part in ([node.key, node.value] if isinstance(node, ast.DictComp) else [node.elt]):
                self._visit(part, inner)
            return
        if isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Store, ast.Del)):
            self._bind(scope, node.id, node)
        elif isinstance(node, ast.NamedExpr):
            target_scope = scope
            while isinstance(target_scope.node, COMPS):
                target_scope = target_scope.parent
            self._bind(target_scope, node.target.id, node)
            self._visit(node.value, scope)
            return
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            for alias in node.names:
                if alias.name == "*":
                    self.dynamic = True
                    continue
                self._bind(scope, (alias.asname or alias.name).split(".")[0], node)
        elif isinstance(node, ast.Global):
            scope.globals.update(node.names)
            self.global_names.update(node.names)
        elif isinstance(node, ast.Nonlocal):
            scope.nonlocals.update(node.names)
            self.nonlocal_names.update(node.names)
        elif isinstance(node, ast.ExceptHandler) and node.name:
            self._bind(scope, node.name, node)
        elif isinstance(node, (ast.MatchAs, ast.MatchStar)) and node.name:
            self._bind(scope, node.name, node)
        elif isinstance(node, ast.MatchMapping) and node.rest:
            self._bind(scope, node.rest, node)
        # Only writes can rebind module names: exec, stores into globals()/vars()/locals(),
        # globals().update(), setattr on a module. Reads of globals() or sys.modules cannot.
        elif (isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "exec"
              and (len(node.args) < 2 or any(w in ast.unparse(node.args[1]) for w in ("globals(", "locals(", "vars(", "__dict__")))):
            self.dynamic = True
        elif (isinstance(node, ast.Subscript) and isinstance(node.ctx, ast.Store) and isinstance(node.value, ast.Call)
              and isinstance(node.value.func, ast.Name) and node.value.func.id in ("vars", "locals", "globals")):
            self.dynamic = True
        elif (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr in ("update", "setdefault")
              and isinstance(node.func.value, ast.Call) and isinstance(node.func.value.func, ast.Name) and node.func.value.func.id == "globals"):
            self.dynamic = True
        elif (isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "setattr" and node.args
              and "sys.modules" in ast.unparse(node.args[0])):
            self.dynamic = True
        elif isinstance(node, ast.Attribute) and isinstance(node.ctx, ast.Store) and isinstance(node.value, ast.Name) and node.value.id == "self":
            self.self_attrs.add(node.attr)
        self._visit_body(node, scope)

    def _visit_target(self, target, scope):
        for n in ast.walk(target):
            if isinstance(n, ast.Name):
                self._bind(scope, n.id, n)
            self.scope_of[n] = scope

    def resolve(self, scope: Scope, name: str):
        cur, first = scope, True
        while cur is not None:
            if name in cur.nonlocals:
                return None
            if name in cur.globals:
                cur, first = self.module, False
            if (first or not isinstance(cur.node, ast.ClassDef)) and name in cur.bindings:
                recs = cur.bindings[name]
                if len(recs) != 1 or not isinstance(recs[0], (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                    return None
                if cur is self.module and (name in self.global_names or self.dynamic):
                    return None
                if cur is not self.module and name in self.nonlocal_names:
                    return None
                return recs[0]
            if cur is self.module:
                return None
            cur, first = cur.parent, False
        return None


def stub(fn, drop_first):
    """An empty function with fn's parameters (defaults and annotations removed)."""
    a = fn.args
    none = ast.Constant(None)
    args = ast.arguments(
        posonlyargs=[ast.arg(x.arg) for x in a.posonlyargs], args=[ast.arg(x.arg) for x in a.args],
        vararg=ast.arg(a.vararg.arg) if a.vararg else None, kwonlyargs=[ast.arg(x.arg) for x in a.kwonlyargs],
        kw_defaults=[none if d is not None else None for d in a.kw_defaults], kwarg=ast.arg(a.kwarg.arg) if a.kwarg else None,
        defaults=[none for _ in a.defaults])
    if drop_first:
        if args.posonlyargs:
            args.posonlyargs = args.posonlyargs[1:]
        elif args.args:
            args.args = args.args[1:]
            if len(args.defaults) > len(args.posonlyargs) + len(args.args):
                args.defaults = args.defaults[1:]
        else:
            return None
    tree = ast.Module([ast.FunctionDef("stub", args, [ast.Pass()], [], None, type_params=[])], [])
    ns = {}
    exec(compile(ast.fix_missing_locations(tree), "stub", "exec"), ns)
    return inspect.signature(ns["stub"])


def decorators_ok(fn):
    names = [d.id if isinstance(d, ast.Name) else None for d in fn.decorator_list]
    return len(names) <= 1 and all(n in ("staticmethod", "classmethod") for n in names)


def class_signature(index, cls, seen=None):
    seen = seen or set()
    if cls in seen or cls.decorator_list or cls.keywords:
        return None
    seen.add(cls)
    inner = index.inner_of_def[cls]
    if "__new__" in inner.bindings or "__call__" in inner.bindings and len(inner.bindings["__call__"]) != 1:
        return None
    bases = [b for b in cls.bases if not (isinstance(b, ast.Name) and b.id == "object")]
    init = inner.bindings.get("__init__")
    if init:
        if len(init) != 1 or not isinstance(init[0], (ast.FunctionDef, ast.AsyncFunctionDef)) or init[0].decorator_list:
            return None
        for b in bases:
            r = index.resolve(index.scope_of[cls], b.id) if isinstance(b, ast.Name) else None
            if not isinstance(r, ast.ClassDef) or class_signature(index, r, seen) is None:
                return None
        return stub(init[0], True)
    if not bases:
        return inspect.Signature()
    if len(bases) != 1 or not isinstance(bases[0], ast.Name):
        return None
    r = index.resolve(index.scope_of[cls], bases[0].id)
    return class_signature(index, r, seen) if isinstance(r, ast.ClassDef) else None


def call_target(index, call):
    """(signature, display name) for the definition this call reaches, or None."""
    scope = index.scope_of.get(call)
    if scope is None:
        return None
    f = call.func
    if isinstance(f, ast.Name):
        r = index.resolve(scope, f.id)
        if isinstance(r, (ast.FunctionDef, ast.AsyncFunctionDef)):
            if isinstance(index.scope_of[r].node, ast.ClassDef) or r.decorator_list:
                return None
            return stub(r, False), f.id
        if isinstance(r, ast.ClassDef):
            sig = class_signature(index, r)
            return (sig, f.id + "()") if sig is not None else None
        return None
    if isinstance(f, ast.Attribute) and isinstance(f.value, ast.Name) and f.value.id == "self":
        fn = scope.node
        if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)) or fn.decorator_list:
            return None
        cls_scope = scope.parent
        if not isinstance(cls_scope.node, ast.ClassDef):
            return None
        first = (fn.args.posonlyargs + fn.args.args)[:1]
        if not first or first[0].arg != "self" or len(scope.bindings.get("self", [])) != 1 or f.attr in index.self_attrs:
            return None
        recs = index.inner_of_def[cls_scope.node].bindings.get(f.attr, [])
        if len(recs) != 1 or not isinstance(recs[0], (ast.FunctionDef, ast.AsyncFunctionDef)) or not decorators_ok(recs[0]):
            return None
        deco = recs[0].decorator_list[0].id if recs[0].decorator_list else ""
        return stub(recs[0], deco != "staticmethod"), "self." + f.attr
    return None


def rejects(sig, call) -> bool:
    """Whether CPython's binding rejects this call shape for every expansion of *x and **x."""
    pos = [None for a in call.args if not isinstance(a, ast.Starred)]
    kw = {k.arg: None for k in call.keywords if k.arg}
    try:
        sig.bind(*pos, **kw)
    except TypeError:
        if any(isinstance(a, ast.Starred) for a in call.args) or any(k.arg is None for k in call.keywords):
            # Only claims that no expansion can fix count: too many plain positional, or bad keyword names.
            try:
                params = list(sig.parameters.values())
                positional = [p for p in params if p.kind in (p.POSITIONAL_ONLY, p.POSITIONAL_OR_KEYWORD)]
                if not any(p.kind == p.VAR_POSITIONAL for p in params) and len(pos) > len(positional):
                    return True
                names = {p.name: p for p in params}
                varkw = any(p.kind == p.VAR_KEYWORD for p in params)
                filled = {p.name for p in positional[:sum(1 for a in call.args[:next((i for i, a in enumerate(call.args) if isinstance(a, ast.Starred)), len(call.args))])]}
                for k in kw:
                    p = names.get(k)
                    if p is None and not varkw:
                        return True
                    if p is not None and p.kind == p.POSITIONAL_ONLY and not varkw:
                        return True
                    if p is not None and k in filled:
                        return True
                return False
            except Exception:
                return False
        return True
    return False


def in_expected_error(tree_src_lines, line):
    window = "\n".join(tree_src_lines[max(0, line - 4):line])
    return "raises(" in window and ("TypeError" in window or "Exception" in window) or "assertRaises" in window


# ------------------------------------------------------------------ data and engines
def corpus():
    files, seen = [], set()
    if (RAW / "index.jsonl").exists():
        for r in map(json.loads, open(RAW / "index.jsonl")):
            if r["lang"] == "python" and r["file"] not in seen:
                seen.add(r["file"])
                t = (RAW / "files" / r["file"]).read_text(encoding="utf-8", errors="replace")
                if len(t) <= 128000:
                    files.append({"path": "corpus/" + r["file"] + ".py", "text": t})
    for name in PY_PROJECTS:
        base = SITE / name
        if not base.exists():
            continue
        for p in sorted(base.rglob("*.py")):
            try:
                t = p.read_text(encoding="utf-8")
            except (UnicodeDecodeError, OSError):
                continue
            if len(t) <= 128000:
                files.append({"path": p.relative_to(SITE).as_posix(), "text": t})
    return files


def engine_dir(ref):
    """A temporary copy of docs/ and run_engine.mjs at a git ref."""
    tmp = Path(tempfile.mkdtemp())
    data = subprocess.run(["git", "-C", str(ROOT), "archive", ref, "docs", "ml/pipeline/run_engine.mjs"], capture_output=True, check=True).stdout
    tarfile.open(fileobj=io.BytesIO(data)).extractall(tmp, filter="data")
    return tmp / "ml" / "pipeline" / "run_engine.mjs"


def run(engine, files):
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump(files, f)
    out = subprocess.run(["node", "--stack-size=4000", str(engine), f.name], capture_output=True, text=True)
    if out.returncode:
        raise SystemExit(out.stderr[-2000:])
    return [n for n in json.loads(out.stdout) if n["rule"] == "py-arg-count"]


def byte_offsets(text):
    lines = text.splitlines(keepends=True)
    starts, acc = [], 0
    for l in lines:
        starts.append(acc)
        acc += len(l.encode("utf-8"))
    return starts


def mutate(text, tree, index, limit=3):
    """Calls that the oracle resolves and accepts, each changed once so CPython rejects it."""
    raw = text.encode("utf-8")
    starts = byte_offsets(text)
    at = lambda line, col: starts[line - 1] + col
    out = collections.defaultdict(list)
    src_lines = text.splitlines()
    calls = [c for c in ast.walk(tree) if isinstance(c, ast.Call)]
    rng.shuffle(calls)
    used = 0
    for call in calls:
        if used >= limit:
            break
        if not isinstance(call, ast.Call) or call.lineno != call.end_lineno:
            continue
        if any(isinstance(a, ast.Starred) for a in call.args) or any(k.arg is None for k in call.keywords):
            continue
        if in_expected_error(src_lines, call.lineno):
            continue
        try:
            target = call_target(index, call)
        except Exception:
            target = None
        if not target or rejects(target[0], call):
            continue
        sig = target[0]
        close = at(call.end_lineno, call.end_col_offset) - 1
        if raw[close:close + 1] != b")":
            continue
        has_args = bool(call.args or call.keywords)
        params = list(sig.parameters.values())
        candidates = []
        candidates.append(("extra argument", raw[:close] + (b", None" if has_args else b"None") + raw[close:]) if not call.keywords else None)
        candidates.append(("unknown keyword", raw[:close] + (b", zz_unknown=None" if has_args else b"zz_unknown=None") + raw[close:]))
        filled = [p for p in params if p.kind == p.POSITIONAL_OR_KEYWORD][:len(call.args)]
        if filled:
            candidates.append(("argument twice", raw[:close] + b", " + filled[0].name.encode() + b"=None" + raw[close:]))
        if call.args and not call.keywords:
            last = call.args[-1]
            begin = at(call.args[-2].end_lineno, call.args[-2].end_col_offset) if len(call.args) > 1 else at(call.func.end_lineno, call.func.end_col_offset) + 1
            end = at(last.end_lineno, last.end_col_offset)
            if raw[begin - 1:begin] in (b"(",) or len(call.args) > 1:
                candidates.append(("missing argument", raw[:begin] + raw[end:]))
        used += 1
        for c in candidates:
            if not c:
                continue
            kind, new = c
            try:
                new_text = new.decode("utf-8")
                new_tree = ast.parse(new_text)
            except (SyntaxError, UnicodeDecodeError, ValueError):
                continue
            # Confirm with the oracle on the changed source.
            new_index = Index(new_tree)
            match = [n for n in ast.walk(new_tree) if isinstance(n, ast.Call) and n.lineno == call.lineno and n.col_offset == call.col_offset]
            if not match:
                continue
            t2 = call_target(new_index, match[0])
            if not t2 or not rejects(t2[0], match[0]):
                continue
            out[kind].append({"line": call.lineno, "text": new_text})
    return out


def judge(files, notes):
    text = {f["path"]: f["text"] for f in files}
    trees, verdicts = {}, collections.Counter()
    sample = []
    for n in notes:
        src = text[n["path"]]
        if n["path"] not in trees:
            try:
                tree = ast.parse(src)
                trees[n["path"]] = (tree, Index(tree))
            except (SyntaxError, ValueError, RecursionError):
                trees[n["path"]] = None
        entry = trees[n["path"]]
        verdict = "unresolved"
        if entry:
            tree, index = entry
            name = n["reason"].split(" ")[0].replace("()", "")
            calls = [c for c in ast.walk(tree) if isinstance(c, ast.Call) and getattr(c.func, "lineno", 0) == n["line"]
                     and (ast.unparse(c.func) == name)]
            resolved = []
            for c in calls:
                try:
                    t = call_target(index, c)
                except Exception:
                    t = None
                if t:
                    resolved.append(rejects(t[0], c))
            if resolved:
                verdict = "real" if any(resolved) else "false"
        verdicts[(n["certainty"], verdict)] += 1
        sample.append({**n, "verdict": verdict})
    return verdicts, sample


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="main")
    ap.add_argument("--per-kind", type=int, default=300)
    args = ap.parse_args()
    files = corpus()
    lines = sum(f["text"].count("\n") + 1 for f in files)
    print(f"{len(files)} files, {lines:,} lines", file=sys.stderr)
    engines = {"current": ROOT / "ml" / "pipeline" / "run_engine.mjs", args.base: engine_dir(args.base)}

    result = {"files": len(files), "lines": lines, "findings": {}, "recall": {}}
    samples = {}
    for name, eng in engines.items():
        notes = run(eng, files)
        verdicts, sample = judge(files, notes)
        result["findings"][name] = {"total": len(notes), **{f"{c} {v}": k for (c, v), k in sorted(verdicts.items())}}
        samples[name] = sample
        print(name, result["findings"][name], file=sys.stderr)

    # Injected bugs, sampled per kind across the corpus.
    pool = collections.defaultdict(list)
    order = files[:]
    rng.shuffle(order)
    for f in order:
        if len(pool) == 4 and all(len(v) >= args.per_kind for v in pool.values()):
            break
        try:
            tree = ast.parse(f["text"])
            index = Index(tree)
        except (SyntaxError, ValueError, RecursionError):
            continue
        try:
            muts = mutate(f["text"], tree, index)
        except RecursionError:
            continue
        for kind, items in muts.items():
            for m in items:
                pool[kind].append({**m, "path": f["path"]})
    mutated = []
    for kind, items in sorted(pool.items()):
        rng.shuffle(items)
        for k, m in enumerate(items[:args.per_kind]):
            mutated.append({"path": f"{m['path'][:-3]}.mut{len(mutated)}.py", "text": m["text"], "kind": kind, "line": m["line"]})
    for name, eng in engines.items():
        notes = run(eng, [{"path": m["path"], "text": m["text"]} for m in mutated])
        hit = {(n["path"], n["line"]) for n in notes}
        per = collections.Counter(), collections.Counter()
        for m in mutated:
            per[1][m["kind"]] += 1
            per[0][m["kind"]] += (m["path"], m["line"]) in hit
        result["recall"][name] = {k: {"found": per[0][k], "of": per[1][k], "recall": round(per[0][k] / per[1][k], 3)} for k in sorted(per[1])}
        print(name, result["recall"][name], file=sys.stderr)

    out = ROOT / "ml" / "results"
    (out / "pycalls.json").write_text(json.dumps(result, indent=1))
    (out / "pycalls_sample.json").write_text(json.dumps({k: [s for s in v if s["verdict"] != "real"][:200] for k, v in samples.items()}, indent=1))
    print(json.dumps(result, indent=1))


if __name__ == "__main__":
    main()
