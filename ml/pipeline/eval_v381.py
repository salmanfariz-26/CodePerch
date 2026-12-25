"""3.8.1: the argument-order model on cleaned data, thresholds from validation data only.

Cleaning (counts in ml/results/data_audit.json):
  1. corpus calls identical to a real buggy call (the buggy file at another revision) are dropped,
     with their synthetic twins;
  2. synthetic swaps identical to a call written that way elsewhere (corpus or a real fix) are dropped:
     both orders occur in correct code, so the swap is not a bug;
  3. real bug/fix pairs whose bug is another entry's fix are dropped (genuinely ambiguous);
  4. validation and test projects whose repository name also exists, under another owner, in the
     training split (forks) are dropped from evaluation.

Two evaluations, each with every threshold chosen on data the scored projects are not in:
  * Cross-validation, 5 folds grouped by repository name (owners removed, so forks stay together).
    For test fold k, fold k+1 is the validation fold: models train on the other three, the threshold
    is the score at which the validation fold's correct calls reach the target false-alarm rate, and
    fold k is scored once. Whole-call results leave out calls that contain a pair trained on.
  * The fixed test split, read once: the shipped model as it is (its own threshold, chosen on the
    3.3 validation split), and models retrained on the cleaned training split with thresholds from
    the cleaned validation split.

Pair-level and whole-call results are reported separately.

    ml/.venv/bin/python ml/pipeline/eval_v381.py [--seeds 3]
"""
from __future__ import annotations

import argparse
import collections
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
from sklearn.neural_network import MLPClassifier

sys.path.insert(0, str(Path(__file__).resolve().parent))
from names import features  # noqa: E402
from train_models import pick_threshold, wilson  # noqa: E402
from train_v38 import type_features, unrealistic  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parent
DATA = ROOT / "data" / "candidates.jsonl"
OUT = ROOT / "results" / "metrics_v381.json"
TARGETS = (0.001, 0.002)


def key(r):
    return (r["callee"], r["p"], r["q"], "".join(r["x"].split()), "".join(r["y"].split()))


def repo(project):
    return project.replace("/", ".").split(".", 1)[-1].lower()


def clean(rows):
    stats = collections.Counter()
    bugs = {key(r) for r in rows if r["origin"] == "realbug"}
    fixes = {key(r) for r in rows if r["origin"] == "realfix"}
    written = {key(r) for r in rows if r["origin"] in ("corpus", "realfix")}
    gone_twins = set()
    for r in rows:
        if r["origin"] == "corpus" and key(r) in bugs:
            r["drop"] = "corpus identical to a real bug"; gone_twins.add((r["call"].rsplit(":", 1)[0], r["i"], r["j"]))
    for r in rows:
        if r.get("drop"):
            continue
        if r["origin"] == "synthetic":
            base = r["call"].rsplit(":", 1)[0]
            if (base, r["i"], r["j"]) in gone_twins:
                r["drop"] = "twin of a dropped corpus call"
            elif key(r) in written:
                r["drop"] = "synthetic swap written that way in correct code"
        if r["origin"] in ("realbug", "realfix") and (key(r) in fixes if r["origin"] == "realbug" else key(r) in bugs):
            r["drop"] = "bug of one entry is the fix of another"
    # the fix of a dropped bug goes with it (and the other way round)
    amb = {r["call"].rsplit(":", 1)[0] for r in rows if r.get("drop") == "bug of one entry is the fix of another"}
    for r in rows:
        if r["origin"] in ("realbug", "realfix", "realbug-other", "realfix-other") and r["call"].rsplit(":", 1)[0] in amb:
            r["drop"] = r.get("drop") or "bug of one entry is the fix of another"
    train_repos = {repo(r["project"]) for r in rows if r["split"] == "train"}
    for r in rows:
        if r["split"] in ("val", "test") and repo(r["project"]) in train_repos and not r.get("drop"):
            other = {p for p in {x["project"] for x in rows if x["split"] == "train"} if repo(p) == repo(r["project"])}
            if other - {r["project"]}:
                r["drop"] = "fork of a training project"
    for r in rows:
        if r.get("drop") and not r.get("eval_only"):
            stats[f"{r['drop']}: {r['origin']}"] += 1
    return dict(stats)


def fold_of(project, folds=5):
    return int(hashlib.sha1(repo(project).encode()).hexdigest()[:8], 16) % folds


def X(rows, typed):
    return np.array([features(r["p"], r["q"], r["x"], r["y"], r["arity"])[1:] + (type_features(r["types"]) if typed else []) for r in rows])


def fit(rows, typed, seed, realistic_only):
    use = [r for r in rows if not (realistic_only and unrealistic(r))]
    return MLPClassifier(hidden_layer_sizes=(16,), alpha=1e-3, max_iter=600, random_state=seed).fit(X(use, typed), [r["label"] for r in use])


def pair_result(rows, s, t):
    bug = [i for i, r in enumerate(rows) if r["origin"] == "realbug"]
    fix = [i for i, r in enumerate(rows) if r["origin"] == "realfix"]
    cor = [i for i, r in enumerate(rows) if r["origin"] == "corpus"]
    k = sum(s[i] >= t for i in bug)
    fp = sum(s[i] >= t for i in cor)
    return {"real_bugs": len(bug), "bugs_flagged": int(k), "recall": round(k / max(1, len(bug)), 4), "recall_95ci": wilson(int(k), len(bug)),
            "fixes_flagged": int(sum(s[i] >= t for i in fix)), "correct_pairs": len(cor), "correct_pairs_flagged": int(fp),
            "fpr": round(fp / max(1, len(cor)), 5), "fpr_95ci": wilson(int(fp), len(cor))}


def call_result(rows, s, t, exclude_calls=frozenset()):
    groups = collections.defaultdict(list)
    for i, r in enumerate(rows):
        if r["origin"] in ("corpus", "realbug", "realbug-other", "realfix", "realfix-other") and r["call"] not in exclude_calls:
            groups[r["call"]].append(i)
    c = collections.Counter()
    for ids in groups.values():
        kinds = {rows[i]["origin"].split("-")[0] for i in ids}
        main = [i for i in ids if rows[i]["origin"] in ("realbug", "realfix")]
        if main and all(rows[i].get("eval_only") for i in main):
            continue
        top = max(ids, key=lambda i: s[i]); hit = s[top] >= t
        if kinds == {"corpus"}:
            c["correct_calls"] += 1; c["correct_calls_flagged"] += hit
        elif "realbug" in kinds:
            c["buggy_calls"] += 1; c["buggy_flagged"] += hit; c["buggy_located"] += hit and rows[top]["origin"] == "realbug"
        elif "realfix" in kinds:
            c["fixed_calls"] += 1; c["fixed_flagged"] += hit
    out = {k: int(v) for k, v in c.items()}
    out["call_fpr"] = round(out.get("correct_calls_flagged", 0) / max(1, out.get("correct_calls", 0)), 5)
    out["buggy_located_95ci"] = wilson(out.get("buggy_located", 0), out.get("buggy_calls", 0))
    return out


MODELS = {"D (3.3 architecture)": (False, False), "TF (types, type-aware swaps)": (True, True)}


def cross_validation(rows, seed):
    live = [r for r in rows if not r.get("drop")]
    fold = np.array([fold_of(r["project"]) for r in live])
    trainable = np.array([not r.get("eval_only") for r in live])
    res = {m: {"pair": {}, "call": {}} for m in MODELS}
    scores = {m: np.zeros(len(live)) for m in MODELS}
    thresholds = {m: {t: np.zeros(len(live)) for t in TARGETS} for m in MODELS}
    for k in range(5):
        v = (k + 1) % 5
        tr = [live[i] for i in np.where(trainable & (fold != k) & (fold != v))[0]]
        va = [live[i] for i in np.where(trainable & (fold == v))[0] if live[i]["origin"] == "corpus"]
        te = np.where(fold == k)[0]
        for m, (typed, realistic) in MODELS.items():
            model = fit(tr, typed, seed, realistic)
            vs = model.predict_proba(X(va, typed))[:, 1]
            scores[m][te] = model.predict_proba(X([live[i] for i in te], typed))[:, 1]
            for t in TARGETS:
                thresholds[m][t][te] = pick_threshold(vs, t)
    # calls in each test fold that contain a pair identical to a row trained on for that fold
    trained_keys = collections.defaultdict(set)
    for i, r in enumerate(live):
        if trainable[i]:
            trained_keys[fold[i]].add((key(r), r["label"]))
    leaky = set()
    for i, r in enumerate(live):
        if r.get("eval_only") and any((key(r), r["label"]) in trained_keys[f] for f in range(5) if f not in (fold[i], (fold[i] + 1) % 5)):
            leaky.add(r["call"])
    pair_rows = [r for r in live if not r.get("eval_only")]
    idx = [i for i, r in enumerate(live) if not r.get("eval_only")]
    for m in MODELS:
        for t in TARGETS:
            th = thresholds[m][t]
            # per-row thresholds: compare score - threshold against 0
            margin = scores[m] - th
            res[m]["pair"][str(t)] = pair_result(pair_rows, margin[idx], 0.0)
            res[m]["call"][str(t)] = call_result(live, margin, 0.0, frozenset(leaky))
    res["leaky_calls_left_out"] = len(leaky)
    return res


def shipped_scores(rows):
    model = json.loads((REPO / "docs" / "model.js").read_text().split("=", 1)[1])
    W1, b1, W2, b2 = np.array(model["W1"]), np.array(model["b1"]), np.array(model["W2"]), model["b2"]
    h = np.maximum(0, X(rows, False) @ W1 + b1)
    return 1 / (1 + np.exp(-(h @ W2 + b2))), model["threshold"]


def fixed_test(rows, seed):
    live = [r for r in rows if not r.get("drop")]
    train = [r for r in live if r["split"] == "train" and not r.get("eval_only")]
    val_corpus = [r for r in live if r["split"] == "val" and r["origin"] == "corpus" and not r.get("eval_only")]
    test = [r for r in live if r["split"] == "test"]
    test_pairs = [r for r in test if not r.get("eval_only")]
    out = {}
    s, t = shipped_scores(test)
    sp = shipped_scores(test_pairs)[0]
    out["shipped 3.3 model, as it is"] = {"threshold": t, "pair": pair_result(test_pairs, sp, t), "call": call_result(test, s, t)}
    for m, (typed, realistic) in MODELS.items():
        model = fit(train, typed, seed, realistic)
        th = pick_threshold(model.predict_proba(X(val_corpus, typed))[:, 1], 0.001)
        st = model.predict_proba(X(test, typed))[:, 1]
        stp = model.predict_proba(X(test_pairs, typed))[:, 1]
        out[m + ", retrained on cleaned data"] = {"threshold": round(th, 6), "pair": pair_result(test_pairs, stp, th), "call": call_result(test, st, th)}
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--seeds", type=int, default=3)
    a = ap.parse_args()
    rows = [json.loads(l) for l in open(DATA)]
    report = {"cleaning": clean(rows), "targets": TARGETS, "cv": {}, "fixed_test": {}}
    print("cleaning:", json.dumps(report["cleaning"], indent=1))
    for seed in range(33, 33 + a.seeds):
        cv = cross_validation(rows, seed)
        report["cv"][seed] = cv
        report["fixed_test"][seed] = fixed_test(rows, seed)
        for m in MODELS:
            p, c = cv[m]["pair"]["0.001"], cv[m]["call"]["0.001"]
            print(f"seed {seed} CV {m:30} pair {p['bugs_flagged']}/{p['real_bugs']} fpr {p['fpr']} fixes {p['fixes_flagged']} | "
                  f"call located {c.get('buggy_located', 0)}/{c.get('buggy_calls', 0)} call fpr {c['call_fpr']} fixed {c.get('fixed_flagged', 0)}")
    for m, e in report["fixed_test"][33].items():
        print(f"TEST {m:48} pair {e['pair']['bugs_flagged']}/{e['pair']['real_bugs']} fpr {e['pair']['fpr']} fixes {e['pair']['fixes_flagged']} | "
              f"call located {e['call'].get('buggy_located', 0)}/{e['call'].get('buggy_calls', 0)} call fpr {e['call']['call_fpr']}")
    report["cv_mean"] = {m: {str(t): {
        "pair_bugs_flagged": round(float(np.mean([report["cv"][s][m]["pair"][str(t)]["bugs_flagged"] for s in report["cv"]])), 2),
        "pair_fpr": round(float(np.mean([report["cv"][s][m]["pair"][str(t)]["fpr"] for s in report["cv"]])), 5),
        "call_located": round(float(np.mean([report["cv"][s][m]["call"][str(t)].get("buggy_located", 0) for s in report["cv"]])), 2),
        "call_fpr": round(float(np.mean([report["cv"][s][m]["call"][str(t)]["call_fpr"] for s in report["cv"]])), 5)}
        for t in TARGETS} for m in MODELS}
    print(json.dumps(report["cv_mean"], indent=1))
    OUT.write_text(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
