"""Measure the logic and complexity checks (docs/structure.js) on real data.

1. Cyclomatic complexity, function by function, against a reference count
   computed from Python's own ast on the same real files.
2. Logic rules on the real single-statement bug fixes of ManySStuBs4J and
   PySStuBs: a useful rule fires on the buggy statement more often than on
   the fixed one. Most fixes are not logic mistakes of the kinds checked, so
   this measures direction and false alarms, not recall.
3. How often each new rule fires on ordinary real code (per 1,000 lines),
   with a seeded sample of findings written out for manual review.

    ml/.venv/bin/python ml/pipeline/eval_structure.py
"""
from __future__ import annotations

import ast
import collections
import csv
import json
import random
import statistics
import subprocess
import sys
import tempfile
import warnings
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
RESULTS = ROOT / "results"
HERE = Path(__file__).parent
STRUCTURE_RULES = {"complex-function", "exponential-recursion", "nested-loop-lookup", "triple-nested-loop", "loop-variable-reused",
                   "mutate-while-iterating", "always-true-or", "always-true-not-equal", "always-false-and", "length-sign",
                   "chained-comparison", "typeof-value", "repeated-condition", "switch-fallthrough", "self-assignment",
                   "discarded-result", "unused-map", "float-equality", "finally-exit"}
warnings.filterwarnings("ignore")
csv.field_size_limit(1 << 30)


def node(script: str, files: list[dict]) -> list[dict]:
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump(files, f)
    out = subprocess.run(["node", str(HERE / script), f.name], capture_output=True, text=True, check=True)
    Path(f.name).unlink()
    return json.loads(out.stdout)


def reference_complexity(fn: ast.AST) -> int:
    """1 + decision points in the body, not counting nested functions."""
    count = 1
    stack = list(fn.body)
    while stack:
        n = stack.pop()
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        if isinstance(n, (ast.If, ast.For, ast.AsyncFor, ast.While, ast.IfExp, ast.ExceptHandler, ast.match_case)):
            count += 1
        elif isinstance(n, ast.BoolOp):
            count += len(n.values) - 1
        elif isinstance(n, ast.comprehension):
            count += 1 + len(n.ifs)
        stack.extend(ast.iter_child_nodes(n))
    return count


def corpus() -> tuple[list[dict], list[dict]]:
    seen, py, java = set(), [], []
    for r in map(json.loads, open(RAW / "index.jsonl")):
        if r["file"] in seen:
            continue
        seen.add(r["file"])
        text = (RAW / "files" / r["file"]).read_text(encoding="utf-8")
        if len(text) > 128_000 or any(len(l) > 1800 for l in text.split("\n")):
            continue
        (py if r["lang"] == "python" else java).append({"path": r["file"].replace(".txt", ".py" if r["lang"] == "python" else ".java"), "text": text})
    return py, java


def main() -> None:
    report = {}
    py_files, java_files = corpus()

    # ---- 1. complexity vs ast
    valid = []
    for f in py_files:
        try:
            f["tree"] = ast.parse(f["text"])
            valid.append(f)
        except (SyntaxError, ValueError, RecursionError):
            pass
    ours = {(m["path"], m["line"]): m for m in node("run_metrics.mjs", [{"path": f["path"], "text": f["text"]} for f in valid])}
    pairs = []
    for f in valid:
        for n in ast.walk(f["tree"]):
            if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
                m = ours.get((f["path"], n.lineno))
                if m and m["name"] == n.name:
                    pairs.append((m["complexity"], reference_complexity(n)))
    total_defs = sum(1 for f in valid for n in ast.walk(f["tree"]) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)))
    diff = [a - b for a, b in pairs]
    flag_ours = [a >= 16 for a, _ in pairs]
    flag_ref = [b >= 16 for _, b in pairs]
    tp = sum(x and y for x, y in zip(flag_ours, flag_ref))
    fp = sum(x and not y for x, y in zip(flag_ours, flag_ref))
    fn = sum(y and not x for x, y in zip(flag_ours, flag_ref))
    report["complexity_vs_python_ast"] = {
        "functions_in_ast": total_defs, "functions_matched": len(pairs),
        "exact": round(sum(d == 0 for d in diff) / len(pairs), 4),
        "within_1": round(sum(abs(d) <= 1 for d in diff) / len(pairs), 4),
        "mean_difference": round(statistics.mean(diff), 3),
        "pearson_r": round(statistics.correlation([a for a, _ in pairs], [b for _, b in pairs]), 4),
        "complex_flag_threshold": 16,
        "complex_flag": {"agree_flagged": tp, "only_ours": fp, "only_reference": fn,
                         "precision": round(tp / max(1, tp + fp), 4), "recall": round(tp / max(1, tp + fn), 4)},
    }

    # ---- 2. real bug/fix statements
    def py_stmt(s: str) -> str:
        # The statements come from function bodies, so they are checked inside one.
        s = s.replace("\\'", "'").replace('\\"', '"').replace("\\\\", "\\").strip()
        return "def t():\n    " + s + ("\n        pass" if s.endswith(":") else "")

    def java_stmt(s: str) -> str:
        return "class T { void t() {\n" + s.strip() + "\n} }"

    files, meta = [], []
    for k, r in enumerate(json.load(open(RAW / "manysstubs4j" / "sstubsLarge"))):
        for side, key in (("bug", "sourceBeforeFix"), ("fix", "sourceAfterFix")):
            files.append({"path": f"j{k}{side}.java", "text": java_stmt(r[key])})
    with open(RAW / "pysstubs" / "pysstubs.csv", newline="", encoding="utf-8") as fh:
        for k, r in enumerate(csv.DictReader(fh)):
            for side, key in (("bug", "line_before"), ("fix", "line_after")):
                files.append({"path": f"p{k}{side}.py", "text": py_stmt(r[key])})
    counts = collections.defaultdict(lambda: {"bug": 0, "fix": 0})
    for chunk in range(0, len(files), 40_000):
        for n in node("run_engine.mjs", files[chunk:chunk + 40_000]):
            if n["rule"] in STRUCTURE_RULES:
                side = "bug" if n["path"].endswith(("bug.java", "bug.py")) else "fix"
                counts[n["rule"]][side] += 1
    report["logic_rules_on_real_bug_fixes"] = {
        "statement_pairs": len(files) // 2,
        "rules": {rule: {**c, "bug_share": round(c["bug"] / max(1, c["bug"] + c["fix"]), 3)} for rule, c in sorted(counts.items())},
        "note": "bug_share above 0.5 means the rule fires more often on the buggy statement than on its fix",
    }

    # ---- 3. density on real code and a sample for review
    notes = [n for n in node("run_engine.mjs", [{"path": f["path"], "text": f["text"]} for f in py_files + java_files]) if n["rule"] in STRUCTURE_RULES]
    kloc = {"python": sum(f["text"].count("\n") + 1 for f in py_files) / 1000, "java": sum(f["text"].count("\n") + 1 for f in java_files) / 1000}
    dens = collections.Counter((("python" if n["path"].endswith(".py") else "java"), n["rule"]) for n in notes)
    report["density_per_kloc"] = {"kloc": {k: round(v, 1) for k, v in kloc.items()},
                                  "rules": sorted([[lang, rule, c, round(c / kloc[lang], 3)] for (lang, rule), c in dens.items()], key=lambda x: -x[3])}
    rng = random.Random(33)
    text = {f["path"]: f["text"].split("\n") for f in py_files + java_files}
    sample = []
    by_rule = collections.defaultdict(list)
    for n in notes:
        by_rule[n["rule"]].append(n)
    for rule, items in sorted(by_rule.items()):
        for n in rng.sample(items, min(6, len(items))):
            lines = text[n["path"]]
            sample.append({"rule": rule, "path": n["path"], "line": n["line"], "reason": n["reason"],
                           "context": lines[max(0, n["line"] - 3): n["line"] + 2]})
    RESULTS.mkdir(exist_ok=True)
    (RESULTS / "structure.json").write_text(json.dumps(report, indent=1))
    (RESULTS / "structure_sample.json").write_text(json.dumps(sample, indent=1))
    print(json.dumps({k: v for k, v in report.items() if k != "density_per_kloc"}, indent=1))
    print("density per 1,000 lines:", report["density_per_kloc"])


if __name__ == "__main__":
    main()
