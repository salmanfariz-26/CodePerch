"""Name features for the argument-order model.

This file is the Python twin of `PerchPairs.features` in docs/pairs.js. Both
must return the same numbers for the same input; tests/test_parity.py and
tests-web/checks.mjs compare them on shared vectors (ml/data/parity.json).

A candidate is one call with a resolvable definition and two argument
positions i < j. The question the model answers: do the argument names match
the parameter names better in the written order or in the swapped order?
"""
from __future__ import annotations

import re

ALIASES = {}
for family in [
    "src source origin", "dst dest destination target", "qty quantity", "num number",
    "idx index", "len length", "msg message", "err error", "min minimum", "max maximum",
    "prev previous", "lat latitude", "lng lon longitude", "dir directory", "addr address",
    "buf buffer", "params parameters", "fn function func", "req request", "res response",
    "pwd password", "val value", "obj object", "cnt count", "pos position", "col column",
    "str string", "ctx context", "cfg config configuration", "img image", "btn button",
    "w width", "h height", "expected exp", "actual act",
]:
    words = family.split()
    canonical = max(words, key=len)  # the full word, so short names still form trigrams
    for w in words:
        ALIASES[w] = canonical
STOP = {"get", "set", "is", "the", "a", "an", "this", "self", "m", "p", "my", "new", "to"}
IDENT = re.compile(r"^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*$")
GETTER = re.compile(r"^((?:[A-Za-z_$][A-Za-z0-9_$]*\.)*[A-Za-z_$][A-Za-z0-9_$]*)\(\s*\)$")
N_FEATURES = 20
FEATURE_NAMES = [
    "bias", "tok p-x", "tok q-y", "tok p-y", "tok q-x", "chr p-x", "chr q-y", "chr p-y", "chr q-x",
    "tok cross-direct", "chr cross-direct", "tok min cross", "tok max direct", "tok p-q", "tok x-y",
    "same arg", "both named", "any unnamed", "prefix cross-direct", "arity>2",
]


def arg_name(expr: str) -> str:
    """Reduce an argument expression to the name it reads as, or '' if none.

    `this.width` -> width, `self.cfg.height` -> cfg.height, `box.getWidth()`
    -> box.getWidth (the 'get' token is dropped later). Literals and complex
    expressions have no name.
    """
    e = expr.strip()
    for prefix in ("this.", "self."):
        if e.startswith(prefix):
            e = e[len(prefix):]
    m = GETTER.match(e)
    if m:
        e = m.group(1)
    return e if IDENT.match(e) and e not in {"true", "false", "null", "None", "True", "False", "undefined"} else ""


def tokens(name: str) -> list[str]:
    last = name.split(".")[-2:]  # the last two parts carry the meaning: box.width
    spaced = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", " ".join(last))
    spaced = re.sub(r"([A-Z]+)([A-Z][a-z])", r"\1 \2", spaced)
    out = []
    for t in re.split(r"[^a-z0-9]+", spaced.lower()):
        if t and t not in STOP:
            out.append(ALIASES.get(t, t))
    return out


def tok_sim(a: str, b: str) -> float:
    x, y = set(tokens(a)), set(tokens(b))
    if not x or not y:
        return 0.0
    return 2 * len(x & y) / (len(x) + len(y))


def grams(name: str) -> set[str]:
    s = "^" + "".join(tokens(name)) + "$"
    return {s[i:i + 3] for i in range(len(s) - 2)} if len(s) > 3 else set()


def chr_sim(a: str, b: str) -> float:
    x, y = grams(a), grams(b)
    if not x or not y:
        return 0.0
    return 2 * len(x & y) / (len(x) + len(y))


def prefix_sim(a: str, b: str) -> float:
    """1 when one name's letters start the other's (num/numerator, len/length)."""
    x, y = "".join(tokens(a)), "".join(tokens(b))
    if len(x) < 2 or len(y) < 2:
        return 0.0
    return 1.0 if x.startswith(y) or y.startswith(x) else 0.0


def features(p: str, q: str, x_expr: str, y_expr: str, arity: int = 2) -> list[float]:
    x, y = arg_name(x_expr), arg_name(y_expr)
    px, qy, py, qx = tok_sim(p, x), tok_sim(q, y), tok_sim(p, y), tok_sim(q, x)
    cpx, cqy, cpy, cqx = chr_sim(p, x), chr_sim(q, y), chr_sim(p, y), chr_sim(q, x)
    pre = (prefix_sim(p, y) + prefix_sim(q, x)) - (prefix_sim(p, x) + prefix_sim(q, y))
    return [
        1.0, px, qy, py, qx, cpx, cqy, cpy, cqx,
        (py + qx) - (px + qy), (cpy + cqx) - (cpx + cqy),
        min(py, qx), max(px, qy), tok_sim(p, q), tok_sim(x, y) if x and y else 0.0,
        1.0 if x_expr.strip() == y_expr.strip() else 0.0,
        1.0 if x and y else 0.0, 0.0 if x and y else 1.0,
        pre, 1.0 if arity > 2 else 0.0,
    ]


# ---------- the shipped v0.2 model's features, for the baseline comparison
OLD_ALIASES = {}
for family in [
    "src source origin", "dst dest destination target", "qty quantity", "num number", "idx index",
    "len length", "msg message", "err error", "min minimum", "max maximum", "prev previous",
    "lat latitude", "lng lon longitude", "dir directory", "addr address", "buf buffer",
    "params parameters", "fn function", "req request", "res response", "pwd password",
    "val value", "obj object",
]:
    words = family.split()
    for w in words:
        OLD_ALIASES[w] = words[0]


def old_tokens(name: str) -> list[str]:
    spaced = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", name).lower()
    return [OLD_ALIASES.get(t, t) for t in re.split(r"[^a-z0-9]+", spaced) if t]


def old_sim(a: str, b: str) -> float:
    x, y = set(old_tokens(a)), set(old_tokens(b))
    return 2 * len(x & y) / max(1, len(x) + len(y))


def old_features(p: str, q: str, x: str, y: str) -> list[float]:
    ax, by, ay, bx = old_sim(p, x), old_sim(q, y), old_sim(p, y), old_sim(q, x)
    return [1, ax, by, ay, bx, min(ay, bx), max(ax, by), old_sim(p, q), old_sim(x, y), float(x == y)]
