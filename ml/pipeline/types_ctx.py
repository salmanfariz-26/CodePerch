"""Declared types for the argument-order data (3.8 experiment).

Parameter types come from the definition (Java signature text, Python
annotations). Argument types come from literals and, for a plain name, the
nearest declaration of that name above the call in the same file (a local, a
parameter or a field). Everything is reduced to a small set of classes so Java,
Python and TypeScript can share it:

    int, float, str, bool, char, null, any (Object, Any, generics), list, map,
    or the class name itself (lowercased), or '' when unknown.

Boxed and primitive forms are the same class (Integer and int are int).
"""
from __future__ import annotations

import ast
import re

from extract import _DECL, _KEYWORDS, blank_java, split_top

NUMERIC = {"int": "int", "integer": "int", "long": "int", "short": "int", "byte": "int", "bigint": "int",
           "double": "float", "float": "float", "number": "float", "bigdecimal": "float",
           "string": "str", "str": "str", "charsequence": "str", "boolean": "bool", "bool": "bool",
           "char": "char", "character": "char", "object": "any", "any": "any", "unknown": "any",
           "list": "list", "arraylist": "list", "collection": "list", "iterable": "list", "set": "list",
           "sequence": "list", "tuple": "list", "map": "map", "hashmap": "map", "dict": "map", "mapping": "map"}
NUM = re.compile(r"^-?(?:0[xX][0-9a-fA-F_]+|[0-9][0-9_]*)([lL])?$")
FLOAT = re.compile(r"^-?(?:[0-9][0-9_]*\.[0-9_]*|\.[0-9]+|[0-9]+)(?:[eE][-+]?[0-9]+)?[fFdD]?$")


def norm_type(t: str) -> str:
    t = re.sub(r"@\w+(\([^)]*\))?", "", t or "")
    t = re.sub(r"\bfinal\b", "", t).strip()
    if not t:
        return ""
    if t.endswith("[]") or t.endswith("..."):
        return "list"
    base = re.split(r"[<\[]", t)[0].strip().split(".")[-1]
    if not base:
        return ""
    if len(base) == 1 and base.isupper():
        return "any"  # a generic type parameter such as T
    low = base.lower()
    if low in ("optional", "union") and "<" in t or "[" in t and low in ("optional",):
        return ""
    return NUMERIC.get(low, low)


def literal_type(expr: str) -> str:
    e = expr.strip()
    if NUM.match(e):
        return "int"
    if FLOAT.match(e) and not e.isdigit():
        return "float"
    if e[:1] == '"' or (e[:1] == "'" and len(e) > 3) or e[:2] in ('f"', "f'", 'r"', "r'"):
        return "str"
    if e[:1] == "'" and len(e) <= 4:
        return "char"
    if e in ("true", "false", "True", "False"):
        return "bool"
    if e in ("null", "None", "undefined"):
        return "null"
    m = re.match(r"^new\s+([A-Za-z_$][\w$.]*)", e)
    if m:
        return norm_type(m.group(1))
    return ""


# ---------------------------------------------------------------- Java
def java_param_types(source: str) -> dict[tuple[str, int], tuple[str, ...]]:
    clean = blank_java(source)
    out: dict[tuple[str, int], list[tuple[str, ...]]] = {}
    for m in _DECL.finditer(clean):
        rtype, name, plist = m.group(1), m.group(2), m.group(3)
        if name in _KEYWORDS or (rtype and rtype in _KEYWORDS) or rtype == "new":
            continue
        types = []
        for p in split_top(plist):
            p = re.sub(r"@\w+(\([^)]*\))?", "", p).strip()
            ident = re.findall(r"[A-Za-z_$][\w$]*", p)
            if len(ident) < 2 or "..." in p:
                types = []
                break
            types.append(norm_type(p[: p.rfind(ident[-1])]))
        if len(types) >= 2:
            out.setdefault((name, len(types)), []).append(tuple(types))
    return {k: v[0] for k, v in out.items() if len(v) == 1}


_JDECL = r"(?:^|[\s(,;{])((?:final\s+)?[A-Za-z_$][\w$.]*(?:<[^;=(){}]*>)?(?:\[\])*)\s+{name}\s*(?:[=;,):]|$)"


def java_arg_type(source: str, line: int, expr: str) -> str:
    t = literal_type(expr)
    if t:
        return t
    e = expr.strip()
    if e.startswith("this."):
        e = e[5:]
    if not re.match(r"^[A-Za-z_$][\w$]*$", e):
        return ""
    lines = source.split("\n")
    above = "\n".join(lines[: max(0, line)])
    best = ""
    for m in re.finditer(_JDECL.replace("{name}", re.escape(e)), above, re.M):
        cand = m.group(1)
        if cand.split(".")[-1] in _KEYWORDS - {"int", "long", "short", "byte", "double", "float", "boolean", "char"}:
            continue
        best = cand
    return norm_type(best)


# ---------------------------------------------------------------- Python
def python_param_types(source: str) -> dict[str, tuple[str, ...]]:
    try:
        tree = ast.parse(source)
    except (SyntaxError, ValueError, RecursionError, MemoryError):
        return {}
    out: dict[str, list[tuple[str, ...]]] = {}

    def types_of(fn, method):
        args = fn.args.posonlyargs + fn.args.args
        if method and args and args[0].arg in ("self", "cls"):
            args = args[1:]
        return tuple(norm_type(ast.unparse(a.annotation)) if a.annotation is not None else "" for a in args)

    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            out.setdefault(node.name, []).append(types_of(node, False))
        elif isinstance(node, ast.ClassDef):
            for sub in node.body:
                if isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    static = any(isinstance(d, ast.Name) and d.id == "staticmethod" for d in sub.decorator_list)
                    out.setdefault("self." + sub.name, []).append(types_of(sub, not static))
                    if sub.name == "__init__":
                        out.setdefault(node.name, []).append(types_of(sub, True))
    return {k: v[0] for k, v in out.items() if len(v) == 1}


def python_arg_type(source: str, line: int, expr: str) -> str:
    t = literal_type(expr)
    if t:
        return t
    e = expr.strip()
    if re.match(r"^\[.*\]$", e) or e.startswith("list("):
        return "list"
    if re.match(r"^\{.*\}$", e) or e.startswith("dict("):
        return "map"
    m = re.match(r"^(?:self\.)?([A-Za-z_]\w*)$", e)
    if not m:
        return ""
    name = m.group(1)
    lines = source.split("\n")[: max(0, line - 1)]
    for l in reversed(lines):
        a = re.match(r"^\s*(?:self\.)?" + re.escape(name) + r"\s*:\s*([\w\[\], .]+?)\s*(?:=|$)", l)
        if a:
            return norm_type(a.group(1))
        b = re.match(r"^\s*(?:self\.)?" + re.escape(name) + r"\s*=\s*(.+?)\s*$", l)
        if b:
            return literal_type(b.group(1)) or ("list" if b.group(1).startswith("[") else "map" if b.group(1).startswith("{") else "")
    return ""


def compat(param: str, arg: str) -> int:
    """1 when the argument's class fits the parameter, -1 when it clearly doesn't, 0 when unknown."""
    if not param or not arg or param == "any" or arg == "any":
        return 0
    if arg == "null":
        return 0  # boxed and primitive share a class, so null may fit
    if param == arg:
        return 1
    if param == "float" and arg == "int":
        return 1  # widening
    if param == "int" and arg == "char":
        return 1
    builtin = {"int", "float", "str", "bool", "char", "list", "map"}
    if param in builtin and arg in builtin:
        return -1
    return 0
