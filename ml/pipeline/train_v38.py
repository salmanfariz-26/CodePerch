"""3.8 experiment: does a learned token-affinity feature beat the shipped 3.3 model?

Every model is scored by grouped 5-fold cross-validation over projects (the same
folds as train_models.py), so each real bug is scored by a model that never saw
its project. Compared:

  D   the shipped 3.3 architecture: MLP 20 -> 16 -> 1 on the name features
  AFF linear, no intercept, on the hashed token affinities alone (affinity.py)
  F   MLP 16 on the name features plus the affinity score
  G   logistic regression on the name features plus the affinity score

For F and G the affinity score of a training row comes from an inner grouped
3-fold split of the training projects (out of fold), so the second stage never
sees an affinity that was fitted on its own row.

Reported, all on held-out folds:
  * pair level, protocol of 3.3: threshold from the training folds' correct
    calls at the target false-alarm rate;
  * pair level, matched: one threshold per model on the pooled held-out correct
    calls, so every model runs at the same measured false-alarm rate;
  * whole call: a correct call is a false alarm if any of its pairs is flagged;
    a real buggy call is caught if any pair is flagged, and located if the
    highest pair is the swapped one; a fixed call is flagged if any pair is.

    ml/.venv/bin/python ml/pipeline/train_v38.py [--seeds 3]
"""
from __future__ import annotations

import argparse
import collections
import hashlib
import json
import sys
import time
from pathlib import Path

import numpy as np
from scipy import sparse
from sklearn.linear_model import LogisticRegression
from sklearn.neural_network import MLPClassifier

sys.path.insert(0, str(Path(__file__).resolve().parent))
from affinity import BUCKETS, hashed  # noqa: E402
from names import features  # noqa: E402
from types_ctx import compat  # noqa: E402
from train_models import REAL_WEIGHT, pick_threshold, wilson  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data" / "candidates.jsonl"
OUT = ROOT / "results" / "metrics_v38.json"
FOLDS = 5
TARGETS = (0.0003, 0.001, 0.002, 0.005)


def fold_of(project: str, folds: int = FOLDS) -> int:
    return int(hashlib.sha1(project.lower().encode()).hexdigest()[:8], 16) % folds


def type_features(t):
    """[both parameter types known, they differ, crossed fit minus written fit]."""
    pt, qt, xt, yt = t
    known = bool(pt and qt)
    fit = (compat(pt, yt) + compat(qt, xt)) - (compat(pt, xt) + compat(qt, yt))
    return [1.0 if known else 0.0, 1.0 if known and pt != qt else 0.0, float(fit)]


def unrealistic(r):
    """A synthetic swap between parameters of different declared types: in typed code it mostly wouldn't compile."""
    pt, qt = r["types"][0], r["types"][1]
    return r["origin"] == "synthetic" and bool(pt and qt) and pt != qt


def load(clean=False):
    rows = [json.loads(l) for l in open(DATA)]
    if clean:
        # A "correct" call identical to a known real buggy call (the same mistake copied elsewhere in the
        # project) is almost surely a bug too: leave it out of training and of the false-alarm counts.
        key = lambda r: (r["callee"], r["p"], r["q"], "".join(r["x"].split()), "".join(r["y"].split()))  # noqa: E731
        bugs = {key(r) for r in rows if r["origin"] == "realbug"}
        for r in rows:
            if r["origin"] == "corpus" and key(r) in bugs:
                r["eval_only"] = True; r["origin"] = "suspect"
        # their synthetic twins go too, so corpus and synthetic stay paired
        gone = {(r["call"].rsplit(":", 1)[0], r["i"], r["j"]) for r in rows if r["origin"] == "suspect"}
        for r in rows:
            if r["origin"] == "synthetic" and (r["call"].rsplit(":", 1)[0], r["i"], r["j"]) in gone:
                r["eval_only"] = True
    F = np.array([features(r["p"], r["q"], r["x"], r["y"], r["arity"])[1:] + type_features(r["types"]) for r in rows])
    ind, val, ptr = [], [], [0]
    for r in rows:
        h = hashed(r["p"], r["q"], r["x"], r["y"], r["callee"])
        ind += list(h.keys()); val += list(h.values()); ptr.append(len(ind))
    H = sparse.csr_matrix((np.array(val), np.array(ind), np.array(ptr)), shape=(len(rows), BUCKETS))
    return rows, F, H


def fit_aff(H, y, w, C):
    m = LogisticRegression(C=C, fit_intercept=False, max_iter=3000, solver="lbfgs")
    m.fit(H, y, sample_weight=w)
    return m.coef_[0]


def run(rows, F, H, seed, C_aff):
    n = len(rows)
    y = np.array([r["label"] for r in rows])
    trainable = np.array([not r.get("eval_only") for r in rows])
    weight = np.array([REAL_WEIGHT if r["origin"] in ("realbug", "realfix") else 1.0 for r in rows])
    fold = np.array([fold_of(r["project"]) for r in rows])
    corpus = np.array([r["origin"] == "corpus" for r in rows])
    N = F[:, :19]  # the 3.3 name features
    realistic = np.array([not unrealistic(r) for r in rows])
    scores = {k: np.zeros(n) for k in ("D", "AFF", "F", "G", "T", "TF")}
    proto = {k: {t: np.zeros(n, dtype=bool) for t in TARGETS} for k in scores}
    for k in range(FOLDS):
        tr = np.where(trainable & (fold != k))[0]
        te = np.where(fold == k)[0]
        # D: as shipped (the 3.3 MLP is fitted without sample weights)
        d = MLPClassifier(hidden_layer_sizes=(16,), alpha=1e-3, max_iter=600, random_state=seed).fit(N[tr], y[tr])
        # T: name + type features, all synthetic swaps; TF: same, without swaps across declared types
        tm = MLPClassifier(hidden_layer_sizes=(16,), alpha=1e-3, max_iter=600, random_state=seed).fit(F[tr], y[tr])
        trf = tr[realistic[tr]]
        tf = MLPClassifier(hidden_layer_sizes=(16,), alpha=1e-3, max_iter=600, random_state=seed).fit(F[trf], y[trf])
        # affinity: out-of-fold for the training rows, full fit for the held-out fold
        inner = np.array([fold_of(rows[i]["project"] + "#inner", 3) for i in tr])
        aff_tr = np.zeros(len(tr))
        for j in range(3):
            a, b = tr[inner != j], np.where(inner == j)[0]
            aff_tr[b] = H[tr[b]] @ fit_aff(H[a], y[a], weight[a], C_aff)
        coef = fit_aff(H[tr], y[tr], weight[tr], C_aff)
        aff_all = H @ coef
        Xf_tr = np.column_stack([N[tr], aff_tr])
        f = MLPClassifier(hidden_layer_sizes=(16,), alpha=1e-3, max_iter=600, random_state=seed).fit(Xf_tr, y[tr])
        g = LogisticRegression(C=1.0, max_iter=4000).fit(Xf_tr, y[tr], sample_weight=weight[tr])
        Xf_te = np.column_stack([N[te], aff_all[te]])
        scores["D"][te] = d.predict_proba(N[te])[:, 1]
        scores["T"][te] = tm.predict_proba(F[te])[:, 1]
        scores["TF"][te] = tf.predict_proba(F[te])[:, 1]
        scores["AFF"][te] = 1 / (1 + np.exp(-aff_all[te]))
        scores["F"][te] = f.predict_proba(Xf_te)[:, 1]
        scores["G"][te] = g.predict_proba(Xf_te)[:, 1]
        # protocol of 3.3: threshold on the training folds' own correct calls
        trc = tr[corpus[tr]]
        own = {"D": d.predict_proba(N[trc])[:, 1], "AFF": 1 / (1 + np.exp(-aff_tr[corpus[tr]])),
               "F": f.predict_proba(np.column_stack([N[trc], aff_tr[corpus[tr]]]))[:, 1],
               "G": g.predict_proba(np.column_stack([N[trc], aff_tr[corpus[tr]]]))[:, 1],
               "T": tm.predict_proba(F[trc])[:, 1], "TF": tf.predict_proba(F[trc])[:, 1]}
        for m in scores:
            for t in TARGETS:
                proto[m][t][te] = scores[m][te] >= pick_threshold(own[m], t)
    return scores, proto


def pair_metrics(rows, s, flagged):
    origin = np.array([r["origin"] for r in rows]); ev = np.array([bool(r.get("eval_only")) for r in rows])
    bug = (origin == "realbug") & ~ev; fix = (origin == "realfix") & ~ev; cor = (origin == "corpus") & ~ev
    syn = (origin == "synthetic") & ~ev
    k, n = int(flagged[bug].sum()), int(bug.sum())
    return {"bugs_flagged": k, "real_bugs": n, "recall": round(k / n, 4), "recall_95ci": wilson(k, n),
            "fixes_flagged": int(flagged[fix].sum()), "corpus_fpr": round(float(flagged[cor].mean()), 5),
            "synthetic_recall": round(float(flagged[syn].mean()), 4)}


def call_metrics(rows, s, t):
    groups = collections.defaultdict(list)
    for i, r in enumerate(rows):
        if r["origin"] in ("corpus", "realbug", "realbug-other", "realfix", "realfix-other"):
            groups[r["call"]].append(i)
    out = {"correct_calls": 0, "correct_calls_flagged": 0, "buggy_calls": 0, "buggy_caught": 0, "buggy_located": 0,
           "fixed_calls": 0, "fixed_flagged": 0}
    for ids in groups.values():
        kinds = {rows[i]["origin"].split("-")[0] for i in ids}
        main = [i for i in ids if rows[i]["origin"] in ("realbug", "realfix")]
        if main and all(rows[i].get("eval_only") for i in main):
            continue  # a duplicate of a real bug already counted
        top = max(ids, key=lambda i: s[i])
        hit = s[top] >= t
        if kinds == {"corpus"}:
            out["correct_calls"] += 1; out["correct_calls_flagged"] += hit
        elif "realbug" in kinds:
            out["buggy_calls"] += 1; out["buggy_caught"] += hit
            out["buggy_located"] += hit and rows[top]["origin"] == "realbug"
        elif "realfix" in kinds:
            out["fixed_calls"] += 1; out["fixed_flagged"] += hit
    out = {k: int(v) for k, v in out.items()}
    out["call_fpr"] = round(out["correct_calls_flagged"] / max(1, out["correct_calls"]), 5)
    out["bug_call_recall"] = round(out["buggy_caught"] / max(1, out["buggy_calls"]), 4)
    out["bug_call_located_95ci"] = wilson(out["buggy_located"], out["buggy_calls"])
    return out


def call_threshold(rows, s, target):
    """Threshold at which the share of correct calls with any flagged pair is <= target."""
    best = collections.defaultdict(lambda: -1.0)
    for i, r in enumerate(rows):
        if r["origin"] == "corpus":
            best[r["call"]] = max(best[r["call"]], s[i])
    return pick_threshold(np.array(list(best.values())), target)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--seeds", type=int, default=3)
    ap.add_argument("--C", type=float, default=0.05)
    ap.add_argument("--clean", action="store_true", help="drop correct-labelled calls identical to a real bug")
    args = ap.parse_args()
    t0 = time.perf_counter()
    rows, F, H = load(args.clean)
    print(f"{len(rows)} rows, {H.nnz / len(rows):.1f} hashed entries per row, loaded in {time.perf_counter() - t0:.0f}s")
    origin = np.array([r["origin"] for r in rows]); ev = np.array([bool(r.get("eval_only")) for r in rows])
    cor = (origin == "corpus") & ~ev; bug = (origin == "realbug") & ~ev
    report = {"buckets": BUCKETS, "C_affinity": args.C, "seeds": {}, "folds": FOLDS, "clean": args.clean,
              "suspect_rows": sum(r["origin"] == "suspect" for r in rows)}
    caught = collections.defaultdict(list)
    for seed in range(33, 33 + args.seeds):
        t1 = time.perf_counter()
        scores, proto = run(rows, F, H, seed, args.C)
        res = {"protocol_3_3": {}, "matched_heldout_fpr": {}, "whole_call_matched": {}}
        for m, s in scores.items():
            res["protocol_3_3"][m] = {str(t): pair_metrics(rows, s, proto[m][t]) for t in TARGETS}
            res["matched_heldout_fpr"][m] = {}
            res["whole_call_matched"][m] = {}
            for t in TARGETS:
                th = pick_threshold(s[cor], t)
                res["matched_heldout_fpr"][m][str(t)] = pair_metrics(rows, s, s >= th)
                res["whole_call_matched"][m][str(t)] = call_metrics(rows, s, call_threshold(rows, s, t))
            th = pick_threshold(s[cor], 0.001)
            caught[m].append(set(np.where(bug & (s >= th))[0].tolist()))
        report["seeds"][seed] = res
        print(f"seed {seed} ({time.perf_counter() - t1:.0f}s)")
        for m in scores:
            e = res["matched_heldout_fpr"][m]
            c = res["whole_call_matched"][m]["0.001"]
            print(f"  {m:4} matched pair recall " + "  ".join(f"{t}: {e[str(t)]['bugs_flagged']:3}" for t in TARGETS)
                  + f" | protocol@0.001 {res['protocol_3_3'][m]['0.001']['bugs_flagged']} (heldout fpr {res['protocol_3_3'][m]['0.001']['corpus_fpr']})"
                  + f" | call@0.001 caught {c['buggy_caught']}/{c['buggy_calls']} located {c['buggy_located']} fixes {c['fixed_flagged']}")
    # Paired comparison with D on the same bugs at matched 0.1% (first seed).
    d0 = caught["D"][0]
    report["paired_vs_D_at_0.001"] = {m: {"only_new": len(caught[m][0] - d0), "only_D": len(d0 - caught[m][0]),
                                          "both": len(caught[m][0] & d0)} for m in caught if m != "D"}
    print("paired vs D at matched 0.1%:", report["paired_vs_D_at_0.001"])
    # Mean over seeds of matched-FPR pair recall and whole-call results.
    report["mean_over_seeds"] = {m: {str(t): {
        "pair_bugs_flagged": round(float(np.mean([report["seeds"][s]["matched_heldout_fpr"][m][str(t)]["bugs_flagged"] for s in report["seeds"]])), 2),
        "call_bugs_located": round(float(np.mean([report["seeds"][s]["whole_call_matched"][m][str(t)]["buggy_located"] for s in report["seeds"]])), 2),
        "protocol_bugs_flagged": round(float(np.mean([report["seeds"][s]["protocol_3_3"][m][str(t)]["bugs_flagged"] for s in report["seeds"]])), 2)}
        for t in TARGETS} for m in caught}
    for m, e in report["mean_over_seeds"].items():
        print(f"mean {m:4} " + "  ".join(f"{t}: pair {e[t]['pair_bugs_flagged']:5} call {e[t]['call_bugs_located']:5}" for t in e))
    out = OUT.with_name("metrics_v38_clean.json") if args.clean else OUT
    out.write_text(json.dumps(report, indent=1))
    print(f"-> {out} ({time.perf_counter() - t0:.0f}s)")


if __name__ == "__main__":
    main()
