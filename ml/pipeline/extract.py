"""Find calls whose definition is in the same file, for Java and Python.

Python uses the standard `ast` module. Java uses a small scanner: comments and
string contents are blanked first, then method and constructor declarations
and calls are matched with balanced parentheses. Both return Call records:

    Call(callee, params, args, line)

Only definitions that are unique in the file for their name and arity are
used, so overloads and same-named methods in different classes are skipped
rather than guessed. Code is parsed, never run.
"""
from __future__ import annotations

import ast
import re
from dataclasses import dataclass


@dataclass(frozen=True)
class Call:
    callee: str
    params: tuple[str, ...]
    args: tuple[str, ...]
    line: int  # 1-based


# ---------------------------------------------------------------- Python
def _param_names(fn: ast.FunctionDef | ast.AsyncFunctionDef, method: bool) -> list[str]:
    names = [a.arg for a in fn.args.posonlyargs + fn.args.args]
    if method and names and names[0] in ("self", "cls"):
        names = names[1:]
    return names


def _parse(source: str):
    try:
        return ast.parse(source)
    except (SyntaxError, ValueError, RecursionError, MemoryError):
        return None


def python_defs(source: str, tree=None) -> dict[str, list[str]]:
    """Unique same-file definitions: name (or self.name for methods) -> parameters."""
    tree = tree or _parse(source)
    if tree is None:
        return {}
    defs: dict[str, list[list[str]]] = {}
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            defs.setdefault(node.name, []).append(_param_names(node, False))
        elif isinstance(node, ast.ClassDef):
            for sub in node.body:
                if isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    is_static = any(isinstance(d, ast.Name) and d.id == "staticmethod" for d in sub.decorator_list)
                    defs.setdefault("self." + sub.name, []).append(_param_names(sub, not is_static))
                    if sub.name == "__init__":
                        defs.setdefault(node.name, []).append(_param_names(sub, True))
    return {k: v[0] for k, v in defs.items() if len(v) == 1 and len(v[0]) >= 2}


def python_calls(source: str) -> list[Call]:
    tree = _parse(source)
    if tree is None:
        return []
    unique = python_defs(source, tree)
    calls = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        f = node.func
        if isinstance(f, ast.Name):
            key = f.id
        elif isinstance(f, ast.Attribute) and isinstance(f.value, ast.Name) and f.value.id in ("self", "cls"):
            key = "self." + f.attr
        else:
            continue
        params = unique.get(key)
        if not params or any(isinstance(a, ast.Starred) for a in node.args) or len(node.args) < 2:
            continue
        args = [ast.unparse(a) for a in node.args[: len(params)]]
        if len(args) >= 2:
            calls.append(Call(key.split(".")[-1], tuple(params[: len(args)]), tuple(args), node.lineno))
    return calls


# ---------------------------------------------------------------- Java
_MODIFIERS = r"(?:(?:public|private|protected|static|final|synchronized|abstract|native|default|strictfp)\s+)*"
_DECL = re.compile(
    r"(?:^|[;{}\s])" + _MODIFIERS
    + r"(?:<[^<>]*(?:<[^<>]*>[^<>]*)*>\s*)?"  # generic method type parameters
    + r"(?:([A-Za-z_$][\w$.]*(?:\s*<[^;{}()]*?>)?(?:\s*\[\s*\])*)\s+)?"  # return type (absent for constructors)
    + r"([A-Za-z_$][\w$]*)\s*\(([^()]*)\)\s*(?:throws\s+[\w$.,\s]+)?\{"
)
_KEYWORDS = {"if", "for", "while", "switch", "catch", "synchronized", "return", "new", "else", "try", "do", "throw"}
_CALL = re.compile(r"(?<![\w$.])(new\s+)?([A-Za-z_$][\w$]*)\s*\(")
_THIS_CALL = re.compile(r"(?<![\w$])this\.([A-Za-z_$][\w$]*)\s*\(")


def blank_java(source: str) -> str:
    """Replace comments and string/char contents with spaces, keeping offsets."""
    out, i, n = [], 0, len(source)
    while i < n:
        c = source[i]
        if source.startswith("//", i):
            j = source.find("\n", i)
            j = n if j < 0 else j
            out.append(" " * (j - i))
            i = j
        elif source.startswith("/*", i):
            j = source.find("*/", i + 2)
            j = n if j < 0 else j + 2
            out.append(re.sub(r"[^\n]", " ", source[i:j]))
            i = j
        elif c in "\"'":
            j = i + 1
            while j < n and source[j] != c and source[j] != "\n":
                j += 2 if source[j] == "\\" else 1
            j = min(j + 1, n)
            out.append(c + "Q" * max(0, j - i - 2) + (c if j - i >= 2 else ""))
            i = j
        else:
            out.append(c)
            i += 1
    return "".join(out)


def split_top(text: str) -> list[str]:
    """Split on commas outside (), [], {} and generic <> in declarations."""
    parts, depth, start = [], 0, 0
    for k, ch in enumerate(text):
        if ch in "([{<":
            depth += 1
        elif ch in ")]}>":
            depth -= 1
        elif ch == "," and depth == 0:
            parts.append(text[start:k])
            start = k + 1
    parts.append(text[start:])
    return [p.strip() for p in parts if p.strip()]


def split_args(text: str) -> list[str]:
    parts, depth, start = [], 0, 0
    for k, ch in enumerate(text):
        if ch in "([{":
            depth += 1
        elif ch in ")]}":
            depth -= 1
        elif ch == "," and depth == 0:
            parts.append(text[start:k])
            start = k + 1
    parts.append(text[start:])
    return [p.strip() for p in parts if p.strip()]


def _balanced(text: str, open_at: int) -> int:
    depth = 0
    for k in range(open_at, min(len(text), open_at + 4000)):
        if text[k] == "(":
            depth += 1
        elif text[k] == ")":
            depth -= 1
            if depth == 0:
                return k
    return -1


def java_defs(source: str, clean: str | None = None) -> tuple[dict, set]:
    """Unique definitions: (name, arity) -> parameters, plus declaration offsets."""
    clean = clean if clean is not None else blank_java(source)
    defs: dict[tuple[str, int], list[tuple[str, ...]]] = {}
    decl_spans = set()
    for m in _DECL.finditer(clean):
        rtype, name, plist = m.group(1), m.group(2), m.group(3)
        if name in _KEYWORDS or (rtype and rtype in _KEYWORDS) or rtype == "new":
            continue
        params = []
        for p in split_top(plist):
            if "..." in p:
                params = []
                break
            ident = re.findall(r"[A-Za-z_$][\w$]*", re.sub(r"@\w+(\([^)]*\))?", "", p))
            if len(ident) < 2:
                params = []
                break
            params.append(ident[-1])
        if len(params) >= 2:
            defs.setdefault((name, len(params)), []).append(tuple(params))
            decl_spans.add(m.start(2))
    return {k: v[0] for k, v in defs.items() if len(v) == 1}, decl_spans


def java_calls(source: str) -> list[Call]:
    clean = blank_java(source)
    line_at = [0]
    for ch in clean:
        line_at.append(line_at[-1] + (ch == "\n"))
    unique, decl_spans = java_defs(source, clean)
    calls = []
    for regex, group in ((_CALL, 2), (_THIS_CALL, 1)):
        for m in regex.finditer(clean):
            name = m.group(group)
            if name in _KEYWORDS or m.start(group) in decl_spans:
                continue
            open_at = m.end() - 1
            close = _balanced(clean, open_at)
            if close < 0:
                continue
            raw_args = split_args(source[open_at + 1:close])
            if len(raw_args) < 2 or close + 1 < len(clean) and clean[close + 1:close + 40].lstrip().startswith("{") and regex is _CALL and not m.group(1):
                continue  # a declaration the regex missed, or an anonymous class body
            params = unique.get((name, len(raw_args)))
            if params:
                calls.append(Call(name, params, tuple(" ".join(a.split()) for a in raw_args), line_at[m.start(group)] + 1))
    return calls


def calls_for(lang: str, source: str) -> list[Call]:
    return python_calls(source) if lang == "python" else java_calls(source)
