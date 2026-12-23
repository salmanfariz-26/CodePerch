"""Measure the static checks on real code, with ground truth where it exists.

1. Python syntax check vs CPython's own parser (ast.parse):
   - false positives: real files CPython accepts, but CodePerch calls broken;
   - recall: the same files with one realistic mistake injected (a dropped
     block colon, a dropped closing bracket, or an extra indent), kept only
     when CPython rejects the result; line accuracy compares error lines.
2. Misspelled-name check vs Python's symbol tables (symtable): a flagged name
   that the module actually binds somewhere is a false positive.
3. JUnit expected/actual rule on the real assertEquals swaps in ManySStuBs4J:
   how often it flags the buggy call and the fixed call.
4. Finding density per rule on all fetched real files (Java and Python), as a
   noise measure: findings per 1,000 lines.

    ml/.venv/bin/python ml/pipeline/eval_rules.py
"""
from __future__ import annotations

import ast
import collections
import json
import random
import subprocess
import symtable
import sys
import tempfile
import warnings
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
RESULTS = ROOT / "results"
SEED = 33
warnings.filterwarnings("ignore")


def run_engine(files: list[dict]) -> list[dict]:
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump(files, f)
        name = f.name
    out = subprocess.run(["node", str(Path(__file__).with_name("run_engine.mjs")), name],
                         capture_output=True, text=True, check=True)
    Path(name).unlink()
    return json.loads(out.stdout)


def parses(text: str) -> tuple[bool, int]:
    try:
        ast.parse(text)
        return True, 0
    except SyntaxError as e:
        return False, e.lineno or 0
    except (ValueError, RecursionError, MemoryError):
        return False, 0


def mutate(text: str, rng: random.Random) -> tuple[str, str] | None:
    lines = text.split("\n")
    kind = rng.choice(["colon", "bracket", "indent"])
    if kind == "colon":
        idx = [i for i, l in enumerate(lines) if l.rstrip().endswith(":") and l.lstrip().split(" ")[0].rstrip(":") in
               ("if", "for", "while", "def", "class", "else", "elif", "try", "except", "with", "finally")]
        if not idx:
            return None
        i = rng.choice(idx)
        lines[i] = lines[i].rstrip()[:-1]
    elif kind == "bracket":
        idx = [i for i, l in enumerate(lines) if l.rstrip().endswith(")") and "(" in l and "#" not in l and '"' not in l and "'" not in l]
        if not idx:
            return None
        i = rng.choice(idx)
        lines[i] = lines[i].rstrip()[:-1]
    else:
        idx = [i for i in range(1, len(lines)) if lines[i].strip() and not lines[i - 1].rstrip().endswith((":", ",", "(", "[", "{", "\\"))
               and lines[i - 1].strip() and not lines[i].lstrip().startswith(("#", ")", "]", "}"))]
        if not idx:
            return None
        i = rng.choice(idx)
        lines[i] = "    " + lines[i]
    return "\n".join(lines), kind


def main() -> None:
    rng = random.Random(SEED)
    index = [json.loads(l) for l in open(RAW / "index.jsonl")]
    seen, py_files, java_files = set(), [], []
    for r in index:
        if r["file"] in seen:
            continue
        seen.add(r["file"])
        text = (RAW / "files" / r["file"]).read_text(encoding="utf-8")
        if len(text) > 128_000 or any(len(l) > 1800 for l in text.split("\n")):
            continue  # the browser edition skips these too
        (py_files if r["lang"] == "python" else java_files).append({"path": r["file"].replace(".txt", ".py" if r["lang"] == "python" else ".java"), "text": text, "role": r["role"]})
    report = {}

    # ---- 1. Python syntax
    valid = [f for f in py_files if parses(f["text"])[0]]
    invalid = [f for f in py_files if not parses(f["text"])[0]]
    notes = run_engine([{"path": f["path"], "text": f["text"]} for f in valid])
    flagged = {n["path"] for n in notes if n["rule"] == "python-syntax"}
    report["python_syntax_false_positives"] = {"files_cpython_accepts": len(valid), "files_flagged": len(flagged),
                                               "false_positive_rate": round(len(flagged) / max(1, len(valid)), 4),
                                               "examples": sorted(flagged)[:5]}
    inv_notes = run_engine([{"path": f["path"], "text": f["text"]} for f in invalid])
    report["python_syntax_on_files_cpython_rejects"] = {"files": len(invalid),
                                                        "flagged": len({n["path"] for n in inv_notes if n["rule"] == "python-syntax"})}
    mutants = []
    for f in valid:
        m = mutate(f["text"], rng)
        if not m:
            continue
        ok, line = parses(m[0])
        if not ok:
            mutants.append({"path": f["path"], "text": m[0], "kind": m[1], "line": line})
    mnotes = run_engine([{"path": m["path"], "text": m["text"]} for m in mutants])
    by_path = collections.defaultdict(list)
    for n in mnotes:
        if n["rule"] == "python-syntax":
            by_path[n["path"]].append(n["line"])
    kinds = collections.defaultdict(lambda: [0, 0, 0])
    for m in mutants:
        k = kinds[m["kind"]]
        k[0] += 1
        if by_path.get(m["path"]):
            k[1] += 1
            if any(abs(l - m["line"]) <= 1 for l in by_path[m["path"]]):
                k[2] += 1
    total = [sum(v[i] for v in kinds.values()) for i in range(3)]
    report["python_syntax_recall_on_injected_errors"] = {
        "mutants": total[0], "detected": total[1], "recall": round(total[1] / max(1, total[0]), 4),
        "same_line_as_cpython_within_1": total[2],
        "by_kind": {k: {"mutants": v[0], "detected": v[1], "line_within_1": v[2]} for k, v in kinds.items()}}

    # ---- 2. misspelled names vs symtable
    spell = [n for n in notes if n["rule"] == "misspelled-name"]
    text_of = {f["path"]: f["text"] for f in valid}
    fp = tp = 0
    examples = []
    for n in spell:
        name = n["reason"].split(" ", 1)[0]
        bound = set()

        def walk(t):
            for s in t.get_symbols():
                if s.is_assigned() or s.is_imported() or s.is_parameter():
                    bound.add(s.get_name())
            for c in t.get_children():
                walk(c)
        try:
            walk(symtable.symtable(text_of[n["path"]], n["path"], "exec"))
        except SyntaxError:
            continue
        if name in bound:
            fp += 1
            examples.append(n["reason"][:120])
        else:
            tp += 1
    report["misspelled_name_vs_symtable"] = {"flags": len(spell), "name_is_bound_somewhere_fp": fp, "name_unbound": tp,
                                             "precision_unbound": round(tp / max(1, len(spell)), 4), "fp_examples": examples[:5]}

    # ---- 3. JUnit expected/actual rule on real swap fixes
    rows = json.load(open(RAW / "manysstubs4j" / "sstubsLarge"))
    asserts = [r for r in rows if r["bugType"] == "SWAP_ARGUMENTS" and r["sourceBeforeFix"].split("(")[0].split(".")[-1] in ("assertEquals", "assertSame", "assertArrayEquals")]
    files = []
    for k, r in enumerate(asserts):
        files.append({"path": f"bug{k}.java", "text": "class T { void t() {\n" + r["sourceBeforeFix"] + ";\n} }"})
        files.append({"path": f"fix{k}.java", "text": "class T { void t() {\n" + r["sourceAfterFix"] + ";\n} }"})
    jn = run_engine(files)
    hit = {n["path"] for n in jn if n["title"] == "Expected and actual may be swapped"}
    bugs = sum(1 for k in range(len(asserts)) if f"bug{k}.java" in hit)
    fixes = sum(1 for k in range(len(asserts)) if f"fix{k}.java" in hit)
    report["junit_rule_on_real_assert_swaps"] = {"real_assert_swaps": len(asserts), "bugs_flagged": bugs, "fixes_flagged": fixes,
                                                 "recall": round(bugs / max(1, len(asserts)), 4),
                                                 "precision_on_pairs": round(bugs / max(1, bugs + fixes), 4)}

    # ---- 4. density on all real files
    all_notes = notes + inv_notes + run_engine([{"path": f["path"], "text": f["text"]} for f in java_files])
    kloc = {"python": sum(f["text"].count("\n") + 1 for f in py_files) / 1000, "java": sum(f["text"].count("\n") + 1 for f in java_files) / 1000}
    dens = collections.Counter((("python" if n["path"].endswith(".py") else "java"), n["rule"], n["certainty"]) for n in all_notes)
    report["density_per_kloc"] = {"kloc": {k: round(v, 1) for k, v in kloc.items()},
                                  "rules": sorted([[lang, rule, cert, c, round(c / kloc[lang], 3)] for (lang, rule, cert), c in dens.items()],
                                                  key=lambda x: -x[4])}
    RESULTS.mkdir(exist_ok=True)
    (RESULTS / "rules.json").write_text(json.dumps(report, indent=1))
    print(json.dumps({k: v for k, v in report.items() if k != "density_per_kloc"}, indent=1))
    print("density (findings per 1,000 lines), top 25:")
    for row in report["density_per_kloc"]["rules"][:25]:
        print("  ", row)


if __name__ == "__main__":
    main()
