"""Data-quality audit of the argument-order dataset (ml/data/candidates.jsonl).

Counts, never examples (the rows quote third-party code):

* suspects   - calls labelled correct that are identical to a real buggy call: where they come from
               (same project, same file path, which split) and whether they are trained on.
* conflicts  - the same (callee, parameters, arguments) with both labels, by the origins involved.
* leakage    - rows of one split identical to rows of another split, and repositories with the same
               name under different owners (forks) that landed in different splits.
* files      - identical file contents across projects (dropped by build_dataset.py, counted here).

    ml/.venv/bin/python ml/pipeline/audit_data.py
"""
from __future__ import annotations

import collections
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data" / "candidates.jsonl"
RAW = ROOT / "data" / "raw"
OUT = ROOT / "results" / "data_audit.json"


def key(r):
    return (r["callee"], r["p"], r["q"], "".join(r["x"].split()), "".join(r["y"].split()))


def main():
    rows = [json.loads(l) for l in open(DATA)]
    index = [json.loads(l) for l in open(RAW / "index.jsonl")]
    path_of = {r["file"]: r["path"] for r in index}
    report = {}

    # ---- suspects
    bugs = collections.defaultdict(list)
    for r in rows:
        if r["origin"] == "realbug":
            bugs[key(r)].append(r)
    sus = [r for r in rows if r["origin"] == "corpus" and key(r) in bugs]
    s = collections.Counter()
    for r in sus:
        b = bugs[key(r)][0]
        f, bf = r["call"].split(":")[0], b["call"].split(":")[0]
        s["total"] += 1
        s["trainable" if not r.get("eval_only") else "evaluation_only_duplicates"] += 1
        s["same_project_as_bug"] += r["project"] == b["project"]
        s["same_split_as_bug"] += r["split"] == b["split"]
        s["same_file_path_as_bug"] += path_of.get(f) == path_of.get(bf)
        s["split_" + r["split"]] += 1
    s["distinct_bugs_involved"] = len({key(r) for r in sus})
    s["projects"] = len({r["project"] for r in sus})
    report["suspects"] = dict(s)

    # ---- conflicting labels on identical candidates
    labels = collections.defaultdict(set)
    origins = collections.defaultdict(set)
    for r in rows:
        if r["origin"].endswith("-other"):
            continue
        labels[key(r)].add(r["label"]); origins[key(r)].add(r["origin"])
    conflict = [k for k, v in labels.items() if len(v) > 1]
    by = collections.Counter("+".join(sorted(origins[k])) for k in conflict)
    report["conflicts"] = {"keys_with_both_labels": len(conflict), "by_origins": dict(by.most_common())}

    # ---- leakage across splits
    first_split = {}
    cross = collections.Counter()
    for r in rows:
        if r["origin"].endswith("-other"):
            continue
        k = (key(r), r["label"])
        if k not in first_split:
            first_split[k] = r["split"]
        elif first_split[k] != r["split"]:
            cross[f"{r['origin']} in {r['split']} identical to a row in {first_split[k]}"] += 1
    owners = collections.defaultdict(set)
    for p in {r["project"] for r in rows}:
        name = p.replace("/", ".").split(".", 1)[-1].lower()
        owners[name].add(p)
    split_of = {r["project"]: r["split"] for r in rows}
    forks = {n: sorted(ps) for n, ps in owners.items() if len(ps) > 1}
    forks_cross = {n: ps for n, ps in forks.items() if len({split_of[p] for p in ps}) > 1}
    report["leakage"] = {"identical_rows_across_splits": dict(cross.most_common()),
                         "trainable_rows_identical_across_splits": sum(v for k, v in cross.items()),
                         "repo_names_under_several_owners": len(forks),
                         "of_which_in_different_splits": len(forks_cross),
                         "projects_in_those": sum(len(v) for v in forks_cross.values())}
    # rows of projects whose repository name also exists under another owner in a different split
    leaky = {p for ps in forks_cross.values() for p in ps}
    report["leakage"]["rows_in_fork_projects"] = collections.Counter(
        f"{r['split']} {r['origin']}" for r in rows if r["project"] in leaky and not r.get("eval_only"))

    # ---- identical file contents across projects
    digests = collections.defaultdict(set)
    for r in index:
        if r["role"] == "corpus":
            digests[hashlib.sha256((RAW / "files" / r["file"]).read_bytes()).hexdigest()].add(r["project"])
    report["files"] = {"corpus_files": sum(1 for r in index if r["role"] == "corpus"),
                       "contents_shared_by_several_projects": sum(1 for v in digests.values() if len(v) > 1)}
    OUT.write_text(json.dumps(report, indent=1, default=dict))
    print(json.dumps(report, indent=1, default=dict))


if __name__ == "__main__":
    main()
