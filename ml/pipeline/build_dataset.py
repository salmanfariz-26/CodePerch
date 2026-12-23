"""Turn fetched files into labelled argument-pair candidates.

Kinds of example (`origin`):

* corpus     - a real call, as written, from a fixed (presumably correct) file. Label 0.
* synthetic  - the same call with two arguments swapped. Label 1. This is the
               DeepBugs-style training signal: real code, artificial mistake.
* realbug    - the call as written in a real SWAP_ARGUMENTS bug. Label 1.
* realfix    - the same call after the developer's fix. Label 0.

Splits are by project (a stable hash of the project name), so no project
appears in two splits. Files with identical content are kept once, and
identical candidates are de-duplicated within and across splits.

    ml/.venv/bin/python ml/pipeline/build_dataset.py
"""
from __future__ import annotations

import collections
import hashlib
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from extract import Call, calls_for, java_defs, python_defs, split_args  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
OUT = ROOT / "data" / "candidates.jsonl"
MAX_PAIRS_PER_CALL = 6


def split_of(project: str) -> str:
    h = int(hashlib.sha256(project.lower().encode()).hexdigest()[:8], 16) % 100
    return "train" if h < 70 else "val" if h < 85 else "test"


def norm(expr: str) -> str:
    return re.sub(r"\s+", "", expr)


def calls_in(statement: str) -> list[tuple[str, list[str]]]:
    """Every call in a statement as (callee name, arguments), nested calls included."""
    out = []
    for m in re.finditer(r"([A-Za-z_$][\w$]*)\s*\(", statement):
        depth, start = 0, m.end() - 1
        for k in range(start, len(statement)):
            depth += statement[k] == "("
            depth -= statement[k] == ")"
            if depth == 0:
                out.append((m.group(1), split_args(statement[start + 1:k])))
                break
    return out


def swapped_pair(before: list[str], after: list[str]) -> tuple[int, int] | None:
    if len(before) != len(after):
        return None
    diff = [k for k in range(len(before)) if norm(before[k]) != norm(after[k])]
    if len(diff) == 2:
        i, j = diff
        if norm(before[i]) == norm(after[j]) and norm(before[j]) == norm(after[i]):
            return i, j
    return None


def unescape_pysstubs(text: str) -> str:
    return text.replace("\\'", "'").replace('\\"', '"').replace("\\\\", "\\")


def main() -> None:
    rows = [json.loads(l) for l in open(RAW / "index.jsonl")]
    external = collections.defaultdict(dict)  # bug file -> (name, arity) -> params
    if (RAW / "definitions.jsonl").exists():
        for d in map(json.loads, open(RAW / "definitions.jsonl")):
            defs, _ = java_defs((RAW / "files" / d["file"]).read_text(encoding="utf-8"))
            for (name, arity), params in defs.items():
                external[d["bug_file"]].setdefault((name, arity), params)
    seen_content, seen_cand = {}, set()
    out, stats = [], collections.Counter()
    for r in sorted(rows, key=lambda r: (r["role"] != "bug", r["project"], r["path"])):
        text = (RAW / "files" / r["file"]).read_text(encoding="utf-8")
        digest = hashlib.sha256(text.encode()).hexdigest()
        split = split_of(r["project"])
        if r["role"] == "corpus" and digest in seen_content:
            stats["duplicate files dropped"] += 1
            continue
        seen_content.setdefault(digest, split)
        calls = calls_for(r["lang"], text)
        skip_lines = set()

        def emit(origin, label, call, i, j, args):
            key = (call.callee, call.params[i], call.params[j], norm(args[i]), norm(args[j]), label)
            if key in seen_cand:
                stats["duplicate candidates dropped"] += 1
                return
            seen_cand.add(key)
            out.append({"split": split, "project": r["project"], "lang": r["lang"], "origin": origin,
                        "label": label, "callee": call.callee, "p": call.params[i], "q": call.params[j],
                        "x": args[i], "y": args[j], "arity": len(call.params), "i": i, "j": j})
            stats[f"{split} {origin}"] += 1

        if r["role"] == "bug":
            before = unescape_pysstubs(r["before"]) if r["lang"] == "python" else r["before"]
            after = unescape_pysstubs(r["after"]) if r["lang"] == "python" else r["after"]
            if r["lang"] == "python":
                pdefs = python_defs(text)
                lookup = lambda name, n: pdefs.get(name) or pdefs.get("self." + name)  # noqa: E731
            else:
                jdefs, _ = java_defs(text)
                lookup = lambda name, n: jdefs.get((name, n)) or external[r["file"]].get((name, n))  # noqa: E731
            match = None
            after_calls = calls_in(after)
            for name, b in calls_in(before):
                for name2, a in after_calls:
                    pair = swapped_pair(b, a) if name2 == name else None
                    params = lookup(name, len(b)) if pair else None
                    if params and len(params) >= len(b):
                        match = (Call(name, tuple(params[:len(b)]), tuple(b), r.get("line") or 0), pair, a)
                        break
                if match:
                    break
            if not match:
                stats[f"{r['lang']} bugs without a resolvable definition"] += 1
            else:
                c, (i, j), fixed = match
                emit("realbug", 1, c, i, j, list(c.args))
                emit("realfix", 0, c, i, j, fixed)
                skip_lines.add(c.line)
                stats[f"{r['lang']} bugs resolved"] += 1
        for c in calls:
            if c.line in skip_lines:
                continue
            pairs = [(i, j) for i in range(len(c.args)) for j in range(i + 1, len(c.args))]
            for i, j in pairs[:MAX_PAIRS_PER_CALL]:
                if norm(c.args[i]) == norm(c.args[j]):
                    continue
                emit("corpus", 0, c, i, j, list(c.args))
                swapped = list(c.args)
                swapped[i], swapped[j] = swapped[j], swapped[i]
                emit("synthetic", 1, c, i, j, swapped)
    with open(OUT, "w") as f:
        for row in out:
            f.write(json.dumps(row) + "\n")
    for k, v in sorted(stats.items()):
        print(f"{k:45} {v}")
    print(f"{len(out)} candidates -> {OUT}")


if __name__ == "__main__":
    main()
