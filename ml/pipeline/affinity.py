"""Learned token affinities for the argument-order model (3.8 experiment).

Evaluated in train_v38.py and not shipped: it did not beat the 3.3 model at a
matched false-alarm rate (ml/MODEL_CARD.md, "3.8 investigation"), so it has no
JavaScript twin.

The v3.3 features say how alike two names are by spelling. They can't know that
`expected` usually receives a literal, or that `count` pairs with `size`. Here
each pair of tokens gets a learned weight. For parameters (p, q) at positions
i < j and arguments (x, y), every (parameter token, argument token) pair in the
written alignment counts +1 and every pair in the crossed alignment -1:

    h = phi(p, x) + phi(q, y) - phi(p, y) - phi(q, x)
      + psi(callee, first, x) + psi(callee, second, y) - psi(callee, first, y) - psi(callee, second, x)

hashed into BUCKETS slots. Swapping x and y negates h, so a linear score with no
intercept is antisymmetric by construction: a call and its swap get opposite
scores. Argument tokens are the name's tokens plus a shape token (#num, #str,
#null, #bool, #new, #call, #const, #member, #name, #expr).
"""
from __future__ import annotations

import re

from names import arg_name, tokens

BUCKETS = 1 << 14
NUM = re.compile(r"^-?(?:0[xX][0-9a-fA-F_]+|[0-9][0-9_]*(?:\.[0-9_]*)?(?:[eE][-+]?[0-9]+)?|\.[0-9]+)[lLfFdDnjJ]?$")
CONST = re.compile(r"^[A-Z][A-Z0-9_]*$")


def shape(expr: str) -> str:
    e = expr.strip()
    if NUM.match(e):
        return "#num"
    if e[:1] in ("'", '"', "`") or e[:2] in ('f"', "f'", 'r"', "r'", 'b"', "b'"):
        return "#str"
    if e in ("true", "false", "True", "False"):
        return "#bool"
    if e in ("null", "None", "undefined", "nil"):
        return "#null"
    if e.startswith("new "):
        return "#new"
    if e.endswith(")"):
        return "#call"
    last = e.split(".")[-1]
    if re.match(r"^[A-Za-z_$][\w$]*$", last) and CONST.match(last) and len(last) > 1:
        return "#const"
    if re.match(r"^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$", e):
        return "#member"
    if re.match(r"^[A-Za-z_$][\w$]*$", e):
        return "#name"
    return "#expr"


def arg_tokens(expr: str) -> list[str]:
    name = arg_name(expr)
    return sorted(set(tokens(name))) + [shape(expr)] if name else [shape(expr)]


def param_tokens(p: str) -> list[str]:
    return sorted(set(tokens(p))) or ["#none"]


def callee_tokens(callee: str) -> list[str]:
    return sorted(set(tokens(callee))) or ["#none"]


def fnv(text: str) -> int:
    h = 0x811C9DC5
    for ch in text:
        h ^= ord(ch)
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h


def hashed(p: str, q: str, x: str, y: str, callee: str) -> dict[int, float]:
    """Sparse h as {bucket: value}."""
    out: dict[int, float] = {}

    def put(key: str, v: float) -> None:
        b = fnv(key) % BUCKETS
        out[b] = out.get(b, 0.0) + v

    P, Q, X, Y, C = param_tokens(p), param_tokens(q), arg_tokens(x), arg_tokens(y), callee_tokens(callee)
    for a, args, sign in ((P, X, 1), (Q, Y, 1), (P, Y, -1), (Q, X, -1)):
        for s in a:
            for t in args:
                put("p\x01" + s + "\x01" + t, sign)
    for role, args, sign in (("1", X, 1), ("2", Y, 1), ("1", Y, -1), ("2", X, -1)):
        for c in C:
            for t in args:
                put("c\x01" + c + "\x01" + role + "\x01" + t, sign)
    return {b: v for b, v in out.items() if v}
