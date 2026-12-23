"""Measure the cross-file checks (docs/project.js) on real multi-file projects
that are already installed on this machine. Nothing is downloaded.

Projects: Python packages in ml/.venv (pip, pytest, pluggy, pygments, joblib,
narwhals, packaging, scikit-learn, SciPy, NumPy), npm's own CommonJS source
and the packages bundled with it (PERCH_NPM, default: npm next to the running
node), and TypeScript sources from a node_modules folder you point to with
PERCH_TS_MODULES (zod and mongodb are used when present). Each is skipped
when it is not there.

1. Import resolution. For every Python import statement, the target file is
   worked out here the way Python's import system does it on the file system
   (packages, namespace packages, relative levels) and compared with the
   engine's resolution.
2. Findings on real code, checked against Python itself: an "imported name not
   found" is real only if importing the module and reading the name fails; an
   argument-count finding is real only if inspect.signature(...).bind() rejects
   the call's shape.
3. Recall on injected bugs: one file at a time, an imported name is misspelled
   or a call gets one extra argument. The sites come from Python's ast and from
   the import statements themselves, not from the engine.
4. Speed of the link pass and of a re-review after one edit; findings per
   1,000 lines.

    ml/.venv/bin/python ml/pipeline/eval_project.py
    PERCH_TS_MODULES=path/to/node_modules ml/.venv/bin/python ml/pipeline/eval_project.py
"""
from __future__ import annotations

import ast
import collections
import json
import os
import shutil
import random
import re
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).parent
ROOT = HERE.parents[1]
RESULTS = ROOT / "ml" / "results"
SITE = Path(next(p for p in sys.path if p.endswith("site-packages") and ".venv" in p))
PY_PROJECTS = ["pip", "_pytest", "pluggy", "pygments", "joblib", "narwhals", "packaging", "sklearn", "scipy", "numpy"]
def default_npm() -> Path:
    node = shutil.which("node")
    return Path(node).parents[1] / "lib" / "node_modules" / "npm" if node else Path("/nonexistent")


NPM = Path(os.environ["PERCH_NPM"]) if os.environ.get("PERCH_NPM") else default_npm()
TS_MODULES = Path(os.environ["PERCH_TS_MODULES"]) if os.environ.get("PERCH_TS_MODULES") else None
TS_SOURCES = {name: TS_MODULES / name / "src" for name in ("zod", "mongodb")} if TS_MODULES else {}
JS_EXT = (".js", ".cjs", ".mjs", ".ts", ".tsx", ".jsx")
rng = random.Random(34)


def typo(name: str) -> str:
    """A one-character slip: drop or swap a letter in the middle of the name."""
    if len(name) < 4:
        return name + name[-1]
    k = rng.randrange(1, len(name) - 2)
    return name[:k] + name[k + 1:] if rng.random() < 0.5 else name[:k] + name[k + 1] + name[k] + name[k + 2:]


def read(p: Path) -> str | None:
    try:
        text = p.read_text(encoding="utf-8")
    except (UnicodeDecodeError, OSError):
        return None
    return text if len(text) < 400_000 else None


def collect() -> tuple[list[dict], list[dict]]:
    py, js = [], []
    for name in PY_PROJECTS:
        files = []
        for p in sorted((SITE / name).rglob("*.py")):
            text = read(p)
            if text is not None:
                files.append({"path": p.relative_to(SITE).as_posix(), "text": text})
        if files:
            py.append({"name": name, "lang": "py", "files": files})
    if NPM.exists():
        files = [{"path": "npm/" + p.relative_to(NPM).as_posix(), "text": t} for p in sorted((NPM / "lib").rglob("*.js")) if (t := read(p))]
        js.append({"name": "npm", "lang": "js", "files": files})
        bundled = []
        for pkg in sorted((NPM / "node_modules").iterdir()):
            sources = [p for p in pkg.rglob("*") if p.suffix in JS_EXT and "node_modules" not in p.relative_to(pkg).parts and not p.name.endswith(".d.ts")]
            if len(sources) >= 8:
                bundled += [{"path": "bundled/" + p.relative_to(NPM / "node_modules").as_posix(), "text": t} for p in sorted(sources) if (t := read(p))]
        js.append({"name": "npm bundled packages", "lang": "js", "files": bundled})
    for name, base in TS_SOURCES.items():
        if base.exists():
            files = [{"path": name + "/" + p.relative_to(base).as_posix(), "text": t} for p in sorted(base.rglob("*"))
                     if p.suffix in JS_EXT and not p.name.endswith(".d.ts") and (t := read(p))]
            js.append({"name": name, "lang": "js", "files": files})
    return py, js


# ---- Python's own resolution, on the file system
def truth_target(path: str, level: int, module: str, paths: set[str], dirs: set[str]) -> str | None:
    """The project file (or namespace dir + '/') Python would import, or None if outside the project."""
    if level:
        base = path.split("/")[:-1]
        for _ in range(level - 1):
            if not base:
                return None
            base.pop()
        parts = base + [p for p in module.split(".") if p]
    else:
        parts = module.split(".")
    stem = "/".join(parts)
    if stem + ".py" in paths:
        return stem + ".py"
    if stem + "/__init__.py" in paths:
        return stem + "/__init__.py"
    if stem in dirs:
        return stem + "/"
    return None


def py_imports(files: list[dict]):
    for f in files:
        try:
            tree = ast.parse(f["text"])
        except (SyntaxError, ValueError, RecursionError):
            continue
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom):
                yield f, node, node.level, node.module or ""
            elif isinstance(node, ast.Import):
                for a in node.names:
                    yield f, node, 0, a.name


def node_json(script: str, payload: dict) -> dict:
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as fh:
        json.dump(payload, fh)
    out = subprocess.run(["node", "--max-old-space-size=8192", str(HERE / script), fh.name], capture_output=True, text=True, check=True)
    os.unlink(fh.name)
    return json.loads(out.stdout)


ORACLE = r"""
import importlib, inspect, json, sys, warnings
warnings.filterwarnings("ignore")
out = []
for q in json.load(open(sys.argv[1])):
    try:
        mod = importlib.import_module(q["module"])
    except BaseException as e:
        out.append("unknown"); continue
    if q["kind"] == "name":
        ok = hasattr(mod, q["name"])
        if not ok:
            try:
                ok = importlib.util.find_spec(q["module"] + "." + q["name"]) is not None
            except BaseException:
                ok = False
        out.append("false" if ok else "real")
    else:
        obj = getattr(mod, q["name"], None)
        try:
            sig = inspect.signature(obj)
        except BaseException:
            out.append("unknown"); continue
        try:
            sig.bind(*([None] * q["positional"]), **{k: None for k in q["keywords"]})
            out.append("false")
        except TypeError:
            out.append("real")
print(json.dumps(out))
"""


def oracle(queries: list[dict]) -> list[str]:
    if not queries:
        return []
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as fh:
        json.dump(queries, fh)
    script = Path(tempfile.mkdtemp()) / "oracle.py"
    script.write_text(ORACLE)
    out = subprocess.run([sys.executable, str(script), fh.name], capture_output=True, text=True, cwd=tempfile.gettempdir(), timeout=900)
    os.unlink(fh.name)
    return json.loads(out.stdout.strip().splitlines()[-1])


def dotted(path: str) -> str:
    return path.removesuffix(".py").removesuffix("/__init__").replace("/", ".")


def call_shape(text: str, line: int) -> tuple[int, list[str]] | None:
    try:
        tree = ast.parse(text)
    except (SyntaxError, ValueError, RecursionError):
        return None
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and node.lineno == line and not any(isinstance(a, ast.Starred) for a in node.args) and all(k.arg for k in node.keywords):
            return len(node.args), [k.arg for k in node.keywords]
    return None


def main() -> None:
    py, js = collect()
    report: dict = {"projects": {}}

    # ---- mutations
    mutations = []
    for proj in py:
        paths = {f["path"] for f in proj["files"]}
        dirs = {"/".join(p.split("/")[:k]) for p in paths for k in range(1, p.count("/") + 1)}
        tops: dict[str, dict] = {}
        trees = {}
        for f in proj["files"]:
            try:
                trees[f["path"]] = ast.parse(f["text"])
            except (SyntaxError, ValueError, RecursionError):
                continue
            tops[f["path"]] = {n.name: n for n in trees[f["path"]].body if isinstance(n, (ast.FunctionDef, ast.ClassDef, ast.AsyncFunctionDef))}
        names_cand, calls_cand = [], []
        for f in proj["files"]:
            tree = trees.get(f["path"])
            if tree is None:
                continue
            bound = {}
            for node in ast.walk(tree):
                if not isinstance(node, ast.ImportFrom):
                    continue
                target = truth_target(f["path"], node.level, node.module or "", paths, dirs)
                if not target or not target.endswith(".py"):
                    continue
                for a in node.names:
                    d = tops.get(target, {}).get(a.name)
                    if d is None:
                        continue
                    names_cand.append((f, node, a))
                    if isinstance(d, (ast.FunctionDef, ast.AsyncFunctionDef)) and not d.decorator_list and not d.args.vararg:
                        bound[a.asname or a.name] = d
            for node in ast.walk(tree):
                # Only calls that already fill every positional parameter: one more is a TypeError.
                if (isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in bound and not node.keywords
                        and len(node.args) == len(bound[node.func.id].args.posonlyargs) + len(bound[node.func.id].args.args)
                        and not any(isinstance(a, ast.Starred) for a in node.args) and node.end_lineno is not None):
                    calls_cand.append((f, node))
        for f, node, a in rng.sample(names_cand, min(40, len(names_cand))):
            lines = f["text"].split("\n")
            ln = lines[a.lineno - 1]
            col = ln.find(a.name, a.col_offset)
            if col < 0:
                continue
            wrong = typo(a.name)
            target = truth_target(f["path"], node.level, node.module or "", paths, dirs)
            if wrong == a.name or wrong in tops.get(target, {}):
                continue
            lines[a.lineno - 1] = ln[:col] + wrong + ln[col + len(a.name):]
            mutations.append({"id": len(mutations), "project": proj["name"], "kind": "misspelled import", "path": f["path"], "text": "\n".join(lines), "line": node.lineno, "rule": "import-missing"})
        for f, node in rng.sample(calls_cand, min(40, len(calls_cand))):
            lines = f["text"].split("\n")
            ln = lines[node.end_lineno - 1]
            k = node.end_col_offset - 1
            if k >= len(ln) or ln[k] != ")":
                continue
            lines[node.end_lineno - 1] = ln[:k] + (", None" if node.args else "None") + ln[k:]
            mutations.append({"id": len(mutations), "project": proj["name"], "kind": "extra argument", "path": f["path"], "text": "\n".join(lines), "line": node.lineno, "rule": "cross-file-arg-count"})
    for proj in js:
        cands = []
        for f in proj["files"]:
            for m in re.finditer(r"(?m)^[ \t]*(?:import[ \t]+\{([^}]*)\}[ \t]*from[ \t]*['\"](\.{1,2}/[^'\"]+)['\"]|const[ \t]+\{([^}:]*)\}[ \t]*=[ \t]*require\(['\"](\.{1,2}/[^'\"]+)['\"]\))", f["text"]):
                names = (m.group(1) or m.group(3) or "").split(",")
                first = names[0].strip().split(" as ")[0].strip()
                if re.fullmatch(r"[A-Za-z_$][\w$]*", first or "") and first != "type":
                    cands.append((f, m, first))
        for f, m, first in rng.sample(cands, min(40, len(cands))):
            start = m.start() + len(m.group(0)) - len(m.group(0).lstrip())
            seg = m.group(0)
            pos = m.start() + seg.index(first)
            wrong = typo(first)
            if wrong == first:
                continue
            text = f["text"][:pos] + wrong + f["text"][pos + len(first):]
            mutations.append({"id": len(mutations), "project": proj["name"], "kind": "misspelled import", "path": f["path"], "text": text,
                              "line": f["text"].count("\n", 0, start) + 1, "rule": "import-missing"})

    result = node_json("run_project.mjs", {"projects": [{"name": p["name"], "files": p["files"]} for p in py + js], "mutations": mutations})

    # ---- 1. resolution against Python's rules
    resolution = collections.Counter()
    by_name = {p["name"]: p for p in py + js}
    for out in result["projects"]:
        proj = by_name[out["name"]]
        if proj["lang"] != "py":
            continue
        paths = {f["path"] for f in proj["files"]}
        dirs = {"/".join(p.split("/")[:k]) for p in paths for k in range(1, p.count("/") + 1)}
        ours = {(t["path"], t["line"], t["level"], t["module"]): t["target"] for t in out["trace"]}
        for f, node, level, module in py_imports(proj["files"]):
            truth = truth_target(f["path"], level, module, paths, dirs)
            got = ours.get((f["path"], node.lineno, level, module), "missing")
            if truth is None:
                resolution["outside project, engine agrees" if got in (None, "missing") else "outside project, engine resolved anyway"] += 1
            elif got == "missing":
                resolution["in project, statement not read"] += 1
            elif got == truth:
                resolution["in project, same file"] += 1
            elif got is None:
                resolution["in project, engine did not resolve"] += 1
            else:
                resolution["in project, different file"] += 1
    inside = sum(v for k, v in resolution.items() if k.startswith("in project"))
    report["python_import_resolution"] = {**dict(resolution), "agreement_in_project": round(resolution["in project, same file"] / max(1, inside), 4)}

    # ---- 2. findings on real code, checked by Python
    findings = []
    queries = []
    for out in result["projects"]:
        proj = by_name[out["name"]]
        texts = {f["path"]: f["text"] for f in proj["files"]}
        for n in out["notes"]:
            item = {"project": out["name"], **n, "verdict": "not checked"}
            if proj["lang"] == "py" and n["rule"] == "import-missing":
                m = re.match(r"(\w+) is not defined in (\S+)\.(?: It|$)", n["reason"])
                if m:
                    item["q"] = len(queries); queries.append({"kind": "name", "module": dotted(m.group(2)), "name": m.group(1)})
            elif proj["lang"] == "py" and n["rule"] == "cross-file-arg-count":
                m = re.match(r"(\w+)(?:\(\))? (?:takes|needs|has no parameter).*?\((\S+), line \d+\)", n["reason"])
                shape = call_shape(texts[n["path"]], n["line"])
                if m and shape:
                    item["q"] = len(queries); queries.append({"kind": "call", "module": dotted(m.group(2)), "name": m.group(1), "positional": shape[0], "keywords": shape[1]})
            findings.append(item)
    verdicts = oracle(queries)
    # CommonJS findings: load the target module in Node and read the property.
    for item in findings:
        m = re.match(r"(\w+) is not exported by (\S+)\.(?: It|$)", item["reason"])
        if by_name[item["project"]]["lang"] != "js" or item["rule"] != "import-missing" or not m:
            continue
        rel = m.group(2)
        file = NPM / "node_modules" / rel.removeprefix("bundled/") if rel.startswith("bundled/") else NPM.parent / rel if rel.startswith("npm/") else None
        if file is None or file.suffix not in (".js", ".cjs"):
            continue
        probe = subprocess.run(["node", "-e", "process.stdout.write(String(require(process.argv[1])[process.argv[2]] === undefined))", str(file), m.group(1)],
                               capture_output=True, text=True, timeout=60)
        item["verdict"] = {"true": "real", "false": "false"}.get(probe.stdout.strip(), "unknown")
    for item in findings:
        if "q" in item:
            item["verdict"] = verdicts[item.pop("q")]
    table = collections.defaultdict(collections.Counter)
    for item in findings:
        table[(by_name[item["project"]]["lang"], item["rule"])][item["verdict"]] += 1
    report["findings_on_real_code"] = {f"{lang} {rule}": dict(c) for (lang, rule), c in sorted(table.items())}

    # ---- 3. recall on injected bugs
    rec = collections.defaultdict(lambda: [0, 0])
    for m in result["mutations"]:
        lang = by_name[m["project"]]["lang"]
        rec[(lang, m["kind"])][0] += m["hit"]
        rec[(lang, m["kind"])][1] += 1
    report["recall_on_injected_bugs"] = {f"{lang} {kind}": {"found": a, "of": b, "recall": round(a / max(1, b), 3)} for (lang, kind), (a, b) in sorted(rec.items())}

    # ---- 4. per project: size, links, speed, density
    for out in result["projects"]:
        counts = collections.Counter(n["rule"] for n in out["notes"])
        report["projects"][out["name"]] = {"files": out["files"], "lines": out["lines"], "links": out["stats"],
                                            "full_review_ms": round(out["fullMs"], 1), "link_pass_ms": round(out["linkMs"], 1),
                                            "re_review_after_one_edit_ms": round(out["incrementalMs"], 1), "files_reanalysed": out["analyzed"],
                                            "findings": dict(counts), "per_kloc": round(sum(counts.values()) / (out["lines"] / 1000), 3)}
    RESULTS.mkdir(exist_ok=True)
    meta = {m["id"]: m for m in mutations}
    misses = [{k: meta[m["id"]][k] for k in ("project", "kind", "path", "line")} | {"code": meta[m["id"]]["text"].split("\n")[meta[m["id"]]["line"] - 1].strip()[:160], "other_note": m["any"]}
              for m in result["mutations"] if not m["hit"]]
    (RESULTS / "project_misses.json").write_text(json.dumps(misses, indent=1))
    (RESULTS / "project.json").write_text(json.dumps(report, indent=1))
    (RESULTS / "project_sample.json").write_text(json.dumps(findings, indent=1))
    print(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
