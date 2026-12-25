"""Compare lightweight models on project-held-out data and export the chosen one.

Candidates
  A. shipped v0.2 model: old 10 features, the weights in git, threshold 0.83
  B. logistic regression on the old 10 features, retrained on real data
  C. logistic regression on the 20 v3.3 name features
  D. small MLP (20 -> 16 -> 1) on the same features
  E. gradient-boosted trees (HistGradientBoosting, 64 trees, depth 3)

Everything that is chosen (model, threshold, calibration) is chosen on the
validation projects. The test projects are scored once, at the end.

The operating threshold is the lowest score whose false-positive rate on
validation corpus calls (real calls as written) stays at or below
TARGET_FPR. A reviewer that flags 1 in 100 correct calls is noise; 1 in 1,000 is the
budget chosen here, so
recall is traded for precision on purpose.

    ml/.venv/bin/python ml/pipeline/train_models.py
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score
from sklearn.neural_network import MLPClassifier

sys.path.insert(0, str(Path(__file__).resolve().parent))
from names import FEATURE_NAMES, features, old_features  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parent
DATA = ROOT / "data" / "candidates.jsonl"
RESULTS = ROOT / "results"
TARGET_FPR = 0.001
REAL_WEIGHT = 5.0  # a real bug or fix counts as five synthetic examples
SEED = 33
SHIPPED = json.loads((REPO / "docs" / "model.js").read_text().split("=", 1)[1]) if (REPO / "docs" / "model.js").exists() else None
OLD_SHIPPED = {"weights": [-5.5028045, -1.3744837, -0.7235237, 2.357608, 2.5255599, 5.5969255,
                           -1.5525302, -0.5196261, 1.1313949, -1.328461], "threshold": 0.83}


def load():
    rows = [json.loads(l) for l in open(DATA)]
    for r in rows:
        r["f"] = features(r["p"], r["q"], r["x"], r["y"], r["arity"])
        r["of"] = old_features(r["p"], r["q"], r["x"].strip(), r["y"].strip())
    return rows


def subset(rows, split, origins):
    return [r for r in rows if r["split"] == split and r["origin"] in origins]


def matrix(rows, key):
    return np.array([r[key] for r in rows], dtype=float), np.array([r["label"] for r in rows])


def sigmoid(z):
    return 1 / (1 + np.exp(-z))


def rates(scores, labels, threshold):
    pred = scores >= threshold
    tp = int((pred & (labels == 1)).sum()); fp = int((pred & (labels == 0)).sum())
    fn = int((~pred & (labels == 1)).sum()); tn = int((~pred & (labels == 0)).sum())
    p = tp / (tp + fp) if tp + fp else 0.0
    rc = tp / (tp + fn) if tp + fn else 0.0
    return {"tp": tp, "fp": fp, "fn": fn, "tn": tn, "accuracy": round((tp + tn) / max(1, len(labels)), 4),
            "precision": round(p, 4), "recall": round(rc, 4),
            "f1": round(2 * p * rc / (p + rc), 4) if p + rc else 0.0,
            "fpr": round(fp / (fp + tn), 5) if fp + tn else 0.0}


def pick_threshold(corpus_scores, target=None):
    """Smallest threshold with corpus FPR <= target (ties broken upwards)."""
    target = TARGET_FPR if target is None else target
    s = np.sort(corpus_scores)[::-1]
    allowed = int(np.floor(target * len(s)))
    t = s[allowed] if allowed < len(s) else s[-1]
    return float(np.nextafter(t, 1.0))


def wilson(k, n, z=1.96):
    """95% Wilson interval for a proportion k/n."""
    if not n:
        return [0.0, 0.0]
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * np.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return [round(float(c - h), 3), round(float(c + h), 3)]


def grouped_cv(rows, fit, key, folds=5, target=None):
    """Every project is scored by a model trained without it.

    Within each fold, the threshold comes from the training folds' corpus calls
    at TARGET_FPR, exactly as in the main run. Returns pooled counts over all
    real bugs/fixes and all corpus calls.
    """
    def fold_of(project):
        return int(__import__("hashlib").sha1(project.lower().encode()).hexdigest()[:8], 16) % folds
    real_s, real_y, corp_s = [], [], []
    for k in range(folds):
        tr = [r for r in rows if fold_of(r["project"]) != k]
        te = [r for r in rows if fold_of(r["project"]) == k]
        w = np.array([REAL_WEIGHT if r["origin"].startswith("real") else 1.0 for r in tr])
        score = fit(tr, w)
        t = pick_threshold(score([r for r in tr if r["origin"] == "corpus"]), target)
        real = [r for r in te if r["origin"] in ("realbug", "realfix")]
        if real:
            real_s += list(score(real) >= t); real_y += [r["label"] for r in real]
        corp_s += list(score([r for r in te if r["origin"] == "corpus"]) >= t)
    real_s, real_y = np.array(real_s), np.array(real_y)
    tp = int((real_s & (real_y == 1)).sum()); fp = int((real_s & (real_y == 0)).sum())
    pos = int((real_y == 1).sum()); neg = int((real_y == 0).sum())
    flagged_corpus = int(np.sum(corp_s))
    return {"real_bugs": pos, "real_fixes": neg, "bugs_flagged": tp, "fixes_flagged": fp,
            "recall": round(tp / pos, 4) if pos else 0, "recall_95ci": wilson(tp, pos),
            "precision_on_pairs": round(tp / (tp + fp), 4) if tp + fp else 0,
            "corpus_calls": len(corp_s), "corpus_flagged": flagged_corpus,
            "corpus_fpr": round(flagged_corpus / max(1, len(corp_s)), 5),
            "corpus_fpr_95ci": wilson(flagged_corpus, len(corp_s))}


def ece(probs, labels, bins=10):
    edges = np.linspace(0, 1, bins + 1)
    total = 0.0
    for lo, hi in zip(edges[:-1], edges[1:]):
        m = (probs >= lo) & (probs < hi if hi < 1 else probs <= hi)
        if m.any():
            total += m.mean() * abs(probs[m].mean() - labels[m].mean())
    return round(float(total), 4)


def main():
    rows = load()
    train = subset(rows, "train", {"corpus", "synthetic", "realbug", "realfix"})
    weight = np.array([REAL_WEIGHT if r["origin"].startswith("real") else 1.0 for r in train])
    Xtr, ytr = matrix(train, "f")
    Otr, _ = matrix(train, "of")
    counts = {s: {o: sum(1 for r in rows if r["split"] == s and r["origin"] == o)
                  for o in ("corpus", "synthetic", "realbug", "realfix")} for s in ("train", "val", "test")}
    projects = {s: len({r["project"] for r in rows if r["split"] == s}) for s in ("train", "val", "test")}
    print("examples", counts, "projects", projects)

    models = {}
    t0 = time.perf_counter()
    lr_old = LogisticRegression(C=1.0, max_iter=2000).fit(Otr[:, 1:], ytr, sample_weight=weight)
    lr_new = LogisticRegression(C=1.0, max_iter=4000).fit(Xtr[:, 1:], ytr, sample_weight=weight)
    mlp = MLPClassifier(hidden_layer_sizes=(16,), alpha=1e-3, max_iter=600, random_state=SEED).fit(Xtr[:, 1:], ytr)
    gbt = HistGradientBoostingClassifier(max_iter=64, max_depth=3, learning_rate=0.1, random_state=SEED).fit(
        Xtr[:, 1:], ytr, sample_weight=weight)
    train_seconds = time.perf_counter() - t0
    models["A shipped v0.2"] = lambda R: sigmoid(matrix(R, "of")[0] @ np.array(OLD_SHIPPED["weights"]))
    models["B old features, retrained LR"] = lambda R: lr_old.predict_proba(matrix(R, "of")[0][:, 1:])[:, 1]
    models["C v3.3 features, LR"] = lambda R: lr_new.predict_proba(matrix(R, "f")[0][:, 1:])[:, 1]
    models["D v3.3 features, MLP 16"] = lambda R: mlp.predict_proba(matrix(R, "f")[0][:, 1:])[:, 1]
    models["E v3.3 features, boosted trees"] = lambda R: gbt.predict_proba(matrix(R, "f")[0][:, 1:])[:, 1]

    report = {"examples": counts, "projects": projects, "target_fpr": TARGET_FPR, "models": {},
              "train_seconds_all_models": round(train_seconds, 2)}
    val_corpus = subset(rows, "val", {"corpus"})
    val_real = subset(rows, "val", {"realbug", "realfix"})
    val_syn = subset(rows, "val", {"corpus", "synthetic"})
    for name, score in models.items():
        threshold = OLD_SHIPPED["threshold"] if name.startswith("A") else pick_threshold(score(val_corpus))
        vr = score(val_real)
        yr = np.array([r["label"] for r in val_real])
        vs, ys = score(val_syn), np.array([r["label"] for r in val_syn])
        report["models"][name] = {
            "threshold": round(threshold, 6),
            "val_real": rates(vr, yr, threshold), "val_real_auc": round(roc_auc_score(yr, vr), 4) if len(set(yr)) > 1 else None,
            "val_synthetic": rates(vs, ys, threshold), "val_synthetic_auc": round(roc_auc_score(ys, vs), 4),
        }
        m = report["models"][name]
        print(f"{name:34} t={threshold:.3f}  val real recall {m['val_real']['recall']:.3f} "
              f"prec {m['val_real']['precision']:.3f} auc {m['val_real_auc']}  | val corpus FPR "
              f"{m['val_synthetic']['fpr']:.4f} synthetic recall {m['val_synthetic']['recall']:.3f} auc {m['val_synthetic_auc']}")

    # Choose on validation: real-bug recall at the fixed FPR budget, then real AUC.
    candidates = [n for n in models if not n.startswith("A")]
    chosen = max(candidates, key=lambda n: (report["models"][n]["val_real"]["recall"],
                                            report["models"][n]["val_real_auc"] or 0,
                                            n.startswith("C")))  # prefer the simplest on ties
    report["chosen"] = chosen
    print("chosen on validation:", chosen)

    # Platt calibration of the chosen score on validation (real + corpus/synthetic, balanced).
    score = models[chosen]
    cal_rows = val_real + val_syn
    s_cal = np.clip(score(cal_rows), 1e-6, 1 - 1e-6)
    y_cal = np.array([r["label"] for r in cal_rows])
    logit = np.log(s_cal / (1 - s_cal)).reshape(-1, 1)
    platt = LogisticRegression(C=1e6, class_weight="balanced").fit(logit, y_cal)
    a, b = float(platt.coef_[0][0]), float(platt.intercept_[0])

    def calibrated(R):
        s = np.clip(score(R), 1e-6, 1 - 1e-6)
        return sigmoid(a * np.log(s / (1 - s)) + b)

    # ---- the one look at the test projects
    test_real = subset(rows, "test", {"realbug", "realfix"})
    test_syn = subset(rows, "test", {"corpus", "synthetic"})
    test = {}
    for name, sc in models.items():
        t = report["models"][name]["threshold"]
        tr, yt = sc(test_real), np.array([r["label"] for r in test_real])
        ts, yts = sc(test_syn), np.array([r["label"] for r in test_syn])
        entry = {"real": rates(tr, yt, t), "real_auc": round(roc_auc_score(yt, tr), 4) if len(set(yt)) > 1 else None,
                 "synthetic": rates(ts, yts, t), "synthetic_auc": round(roc_auc_score(yts, ts), 4),
                 "by_language": {}}
        for lang in ("java", "python"):
            sub = [r for r in test_real if r["lang"] == lang]
            if sub:
                entry["by_language"][lang] = rates(sc(sub), np.array([r["label"] for r in sub]), t)
        # The v0.2 engine only looked at two-parameter definitions: report that scope too.
        two = [r for r in test_real if r["arity"] == 2]
        if two:
            entry["real_two_param_only"] = rates(sc(two), np.array([r["label"] for r in two]), t)
        test[name] = entry
    report["test"] = test
    cal_test = test_real + test_syn
    pc = calibrated(cal_test)
    yc = np.array([r["label"] for r in cal_test])
    report["calibration"] = {"method": "Platt scaling on validation", "a": a, "b": b,
                             "test_ece_before": ece(np.clip(score(cal_test), 0, 1), yc),
                             "test_ece_after": ece(pc, yc),
                             "test_brier_after": round(float(np.mean((pc - yc) ** 2)), 4)}
    for name, e in test.items():
        print(f"TEST {name:34} real: P {e['real']['precision']:.3f} R {e['real']['recall']:.3f} F1 {e['real']['f1']:.3f} "
              f"FPR {e['real']['fpr']:.3f} AUC {e['real_auc']} | corpus FPR {e['synthetic']['fpr']:.4f} "
              f"synthetic R {e['synthetic']['recall']:.3f}")
    print("calibration", report["calibration"])

    # ---- grouped cross-validation over all projects (real bugs are scarce)
    def fit_lr_new(tr, w):
        X, y = matrix(tr, "f")
        m = LogisticRegression(C=1.0, max_iter=4000).fit(X[:, 1:], y, sample_weight=w)
        return lambda R: m.predict_proba(matrix(R, "f")[0][:, 1:])[:, 1]

    def fit_lr_old(tr, w):
        X, y = matrix(tr, "of")
        m = LogisticRegression(C=1.0, max_iter=2000).fit(X[:, 1:], y, sample_weight=w)
        return lambda R: m.predict_proba(matrix(R, "of")[0][:, 1:])[:, 1]

    def fit_gbt(tr, w):
        X, y = matrix(tr, "f")
        m = HistGradientBoostingClassifier(max_iter=64, max_depth=3, learning_rate=0.1, random_state=SEED).fit(X[:, 1:], y, sample_weight=w)
        return lambda R: m.predict_proba(matrix(R, "f")[0][:, 1:])[:, 1]

    def fit_mlp(tr, w):
        X, y = matrix(tr, "f")
        m = MLPClassifier(hidden_layer_sizes=(16,), alpha=1e-3, max_iter=600, random_state=SEED).fit(X[:, 1:], y)
        return lambda R: m.predict_proba(matrix(R, "f")[0][:, 1:])[:, 1]

    shipped = models["A shipped v0.2"]
    cv = {"B old features, retrained LR": grouped_cv(rows, fit_lr_old, "of"),
          "C v3.3 features, LR": grouped_cv(rows, fit_lr_new, "f"),
          "D v3.3 features, MLP 16": grouped_cv(rows, fit_mlp, "f"),
          "E v3.3 features, boosted trees": grouped_cv(rows, fit_gbt, "f")}
    real_all = [r for r in rows if r["origin"] in ("realbug", "realfix")]
    corp_all = [r for r in rows if r["origin"] == "corpus"]
    rs = shipped(real_all) >= OLD_SHIPPED["threshold"]; ry = np.array([r["label"] for r in real_all])
    cs = shipped(corp_all) >= OLD_SHIPPED["threshold"]
    tp = int((rs & (ry == 1)).sum()); fp = int((rs & (ry == 0)).sum())
    cv["A shipped v0.2"] = {"real_bugs": int((ry == 1).sum()), "real_fixes": int((ry == 0).sum()), "bugs_flagged": tp,
                            "fixes_flagged": fp, "recall": round(tp / max(1, (ry == 1).sum()), 4),
                            "recall_95ci": wilson(tp, int((ry == 1).sum())),
                            "precision_on_pairs": round(tp / (tp + fp), 4) if tp + fp else 0,
                            "corpus_calls": len(corp_all), "corpus_flagged": int(cs.sum()),
                            "corpus_fpr": round(float(cs.mean()), 5), "corpus_fpr_95ci": wilson(int(cs.sum()), len(corp_all)),
                            "note": "not retrained; scored on every project"}
    report["grouped_cv"] = cv
    # Recall at matched false-positive budgets, so models are compared fairly.
    curve = {}
    for target in (0.0003, 0.001, 0.002, 0.005):
        curve[str(target)] = {n: {k: v for k, v in grouped_cv(rows, f, "f", target=target).items()
                                  if k in ("bugs_flagged", "real_bugs", "recall", "recall_95ci", "fixes_flagged", "corpus_fpr")}
                              for n, f in (("B old features, retrained LR", fit_lr_old), ("C v3.3 features, LR", fit_lr_new),
                                           ("D v3.3 features, MLP 16", fit_mlp), ("E v3.3 features, boosted trees", fit_gbt))}
        for n, e in curve[str(target)].items():
            print(f"FPR<={target:<6} {n:34} recall {e['recall']:.3f} {e['recall_95ci']} fixes flagged {e['fixes_flagged']} corpus FPR {e['corpus_fpr']}")
    report["matched_fpr_cv"] = curve
    for name, e in cv.items():
        print(f"CV   {name:34} real bugs flagged {e['bugs_flagged']}/{e['real_bugs']} (recall {e['recall']:.3f} {e['recall_95ci']}), "
              f"fixes flagged {e['fixes_flagged']}, corpus FPR {e['corpus_fpr']:.4f} {e['corpus_fpr_95ci']}")

    # ---- export the chosen model for the browser and the Mac app
    t = report["models"][chosen]["threshold"]
    export = {"version": "3.3", "kind": None, "threshold": round(t, 6), "platt": [round(a, 6), round(b, 6)],
              "features": FEATURE_NAMES}
    if chosen.startswith("C"):
        export["kind"] = "logistic"
        export["weights"] = [round(float(lr_new.intercept_[0]), 6)] + [round(float(w), 6) for w in lr_new.coef_[0]]
    elif chosen.startswith("D"):
        export["kind"] = "mlp"
        export["W1"] = np.round(mlp.coefs_[0], 6).tolist(); export["b1"] = np.round(mlp.intercepts_[0], 6).tolist()
        export["W2"] = np.round(mlp.coefs_[1][:, 0], 6).tolist(); export["b2"] = round(float(mlp.intercepts_[1][0]), 6)
    elif chosen.startswith("E"):
        export["kind"] = "trees"
        export["trees"] = export_trees(gbt)
        export["base"] = round(float(gbt._baseline_prediction.ravel()[0]), 6)
    else:
        export["kind"] = "logistic-old"
        export["weights"] = [round(float(lr_old.intercept_[0]), 6)] + [round(float(w), 6) for w in lr_old.coef_[0]]
    # False-alarm table for the interface: among argument pairs of correct calls from projects the
    # model never trained on (validation + test), how many score at least s?
    held = subset(rows, "val", {"corpus"}) + subset(rows, "test", {"corpus"})
    hs = np.sort(score(held))[::-1]
    table = []
    for k in (1, 2, 3, 5, 8, 12, 20, 30, 50):
        if k <= len(hs) and hs[k - 1] >= t:
            table.append([round(float(hs[k - 1]), 6), k, len(hs)])
    export["false_alarms"] = table  # [score, correct pairs at or above it, correct pairs checked]
    report["false_alarm_table"] = table
    text = "globalThis.PerchModel = " + json.dumps(export, separators=(",", ":")) + "\n"
    (REPO / "docs" / "model.js").write_text(text)
    report["export_bytes"] = len(text.encode())
    # Vectors for the JS parity test: Python features and scores for real candidates.
    test_rows = [r for r in rows if r["split"] == "test"]
    probe = test_rows[:: max(1, len(test_rows) // 200)][:200]
    parity = [{"p": r["p"], "q": r["q"], "x": r["x"], "y": r["y"], "arity": r["arity"],
               "f": [round(v, 9) for v in r["f"]], "score": round(float(score([r])[0]), 9)} for r in probe]
    (ROOT / "data").mkdir(exist_ok=True)
    (ROOT / "data" / "parity.json").write_text(json.dumps(parity))
    RESULTS.mkdir(exist_ok=True)
    (RESULTS / "metrics.json").write_text(json.dumps(report, indent=1))
    print(f"exported {chosen} ({report['export_bytes']} bytes) -> docs/model.js; metrics -> ml/results/metrics.json")


def export_trees(gbt):
    trees = []
    for predictors in gbt._predictors:
        nodes = predictors[0].nodes
        trees.append([[int(n["feature_idx"]), round(float(n["num_threshold"]), 6), int(n["left"]), int(n["right"]),
                       int(n["is_leaf"]), round(float(n["value"]), 6)] for n in nodes])
    return trees


if __name__ == "__main__":
    main()
