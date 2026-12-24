"""Measure the Python unreachable-code check (docs/semantic.js) against Python's own ast.

The reference: in any statement list, a statement that follows return, raise,
continue or break can never run. The engine's check reads indentation, not a
syntax tree, so this compares the two on real files:

1. Clean real files: findings that agree with the reference, ours only, and
   reference only.
2. Injected: a new statement placed after a real return, raise, continue or
   break, at the same indentation. A mutation counts only if ast still parses
   the file and the reference flags that line.

    ml/.venv/bin/python ml/pipeline/eval_semantic_py.py
"""
from __future__ import annotations

import ast
import json
import random
import sys
import warnings

sys.path.insert(0, str(__import__("pathlib").Path(__file__).parent))
from eval_structure import RESULTS, corpus, node  # noqa: E402

warnings.filterwarnings("ignore")
EXITS = (ast.Return, ast.Raise, ast.Continue, ast.Break)


def reference(tree: ast.AST) -> set[int]:
    lines = set()
    for n in ast.walk(tree):
        for field in ("body", "orelse", "finalbody", "handlers"):
            body = getattr(n, field, None)
            if not isinstance(body, list):
                continue
            for a, b in zip(body, body[1:]):
                if isinstance(a, EXITS) and isinstance(b, ast.stmt):
                    lines.add(b.lineno)
    return lines


def parses(text: str) -> ast.AST | None:
    try:
        return ast.parse(text)
    except (SyntaxError, ValueError, RecursionError, MemoryError):
        return None


def ours(files: list[dict]) -> dict[str, set[int]]:
    found: dict[str, set[int]] = {f["path"]: set() for f in files}
    for n in node("run_engine.mjs", files):
        if n["rule"] == "unreachable-code":
            found[n["path"]].add(n["line"])
    return found


def main() -> None:
    rng = random.Random(37)
    py, _ = corpus()
    files = [f for f in py if parses(f["text"])]
    lines = sum(f["text"].count("\n") + 1 for f in files)
    got = ours(files)
    agree = ours_only = ref_only = 0
    for f in files:
        ref = reference(parses(f["text"]))
        agree += len(ref & got[f["path"]])
        ours_only += len(got[f["path"]] - ref)
        ref_only += len(ref - got[f["path"]])

    # Injections: after a real exit statement, add a line at the same indentation.
    mutants, expected = [], {}
    for f in rng.sample(files, len(files)):
        if len(mutants) >= 300:
            break
        tree = parses(f["text"])
        exits = [n for n in ast.walk(tree) if isinstance(n, EXITS) and n.end_lineno == n.lineno]
        if not exits:
            continue
        e = rng.choice(exits)
        src = f["text"].split("\n")
        line = src[e.lineno - 1]
        # one exit statement alone on its line, so the new line sits in the same block
        if line[e.col_offset:].rstrip() != ast.get_source_segment(f["text"], e) or line[:e.col_offset].strip():
            continue
        src.insert(e.lineno, line[:e.col_offset] + "perch_unreached = 1")
        text = "\n".join(src)
        t = parses(text)
        if not t or (e.lineno + 1) not in reference(t):
            continue
        path = "m" + str(len(mutants)) + "-" + f["path"]
        mutants.append({"path": path, "text": text})
        expected[path] = e.lineno + 1
    hit = ours(mutants)
    same = sum(1 for p, l in expected.items() if l in hit[p])

    result = {
        "about": "Python unreachable-code check against Python's ast on real files (see the header of ml/pipeline/eval_semantic_py.py).",
        "files": len(files), "lines": lines,
        "clean": {"agree": agree, "ours_only": ours_only, "ast_only": ref_only},
        "injected": {"confirmed_by_ast": len(mutants), "same_line": same, "recall_same_line": round(same / max(1, len(mutants)), 3)},
    }
    (RESULTS / "semantic_py.json").write_text(json.dumps(result, indent=1))
    print(json.dumps(result, indent=1))


if __name__ == "__main__":
    main()
