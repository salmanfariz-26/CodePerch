# Model card: argument-order classifier 3.3

## What it does

Given a call to a function whose definition is in view, the model scores each pair of arguments for "these two look swapped". It reads names only: the parameter names from the definition and the argument expressions at the call. A finding is raised when the best pair scores at or above the threshold. It never reads values, types or behaviour.

- **Languages:** JavaScript, TypeScript, Python, Java. Calls with 2 to 6 arguments, at most 6 pairs per call.
- **Where it runs:** in the browser's Web Worker, in Node, and in JavaScriptCore inside the Mac app. Same file, `docs/model.js`, everywhere.
- **Output in the app:** certainty is always *Possible*. Severity is high when, on held-out projects, fewer than 1 in 2,000 correct calls scored as high.

## Architecture

| | |
| --- | --- |
| Type | Multilayer perceptron, 19 inputs, one hidden layer of 16 ReLU units, sigmoid output |
| Features | 20 hand-built name-similarity features (token Dice, character-trigram Dice, prefix match, direct vs crossed alignment, arity). Listed in `docs/model.js` and `ml/pipeline/names.py` |
| Size | 3,625 bytes of JSON (weights, threshold, calibration, false-alarm table) |
| Inference | About 10 µs per argument pair for features plus score, in Node on an Apple M5 |
| Threshold | 0.997034, set on validation for a 0.1% false-alarm rate on correct calls |
| Training time | 1.6 s for all five candidate models together, on CPU |

## Training data

Real Java and Python code and real swapped-argument fixes from ManySStuBs4J and PySStuBs, split by project. See [DATASETS.md](DATASETS.md).

| Split | Correct calls | Synthetic swaps | Real bugs | Real fixes | Projects |
| --- | --- | --- | --- | --- | --- |
| Train | 46,827 | 46,827 | 89 | 89 | 619 |
| Validation | 11,325 | 11,325 | 22 | 22 | 128 |
| Test | 9,944 | 9,944 | 9 | 9 | 117 |

Real examples carry 5 times the weight of synthetic ones during training.

## How it was chosen

Five models were trained on identical data and compared on validation (real-bug recall at the 0.1% budget, then AUC):

- A: the v0.2 weights as shipped (10 features, synthetic training)
- B: logistic regression on the v0.2 features, retrained on real data
- C: logistic regression on the 3.3 features
- D: MLP on the 3.3 features (**chosen**)
- E: gradient-boosted trees (64 trees, depth 3) on the 3.3 features

## Results

All numbers below come from `ml/results/metrics.json`, written by `train_models.py`.

**Real bugs, grouped 5-fold cross-validation** (each of 120 bugs scored by a model that never saw its project; 95% Wilson intervals):

| Model | Bugs caught | Recall | Fixes flagged (of 120) | False alarms on 68,096 correct calls |
| --- | --- | --- | --- | --- |
| A v0.2 as shipped | 30 | 25.0% [18.1, 33.4] | 10 | 0.034% |
| B old features, retrained | 33 | 27.5% [20.3, 36.1] | 9 | 0.07% |
| C new features, LR | 35 | 29.2% [21.8, 37.8] | 11 | 0.09% |
| **D new features, MLP** | **47** | **39.2% [30.9, 48.1]** | 11 | 0.11% |
| E boosted trees | 47 | 39.2% [30.9, 48.1] | 11 | 0.11% |

**Recall at matched false-alarm budgets** (cross-validated; the fair comparison):

| Budget | B old LR | C new LR | D MLP | E trees |
| --- | --- | --- | --- | --- |
| 0.03% | 21.7% | 15.8% | 27.5% | 26.7% |
| 0.1% | 27.5% | 29.2% | 39.2% | 39.2% |
| 0.2% | 41.7% | 47.5% | 48.3% | 49.2% |
| 0.5% | 52.5% | 58.3% | 60.0% | 60.0% |

At v0.2's own operating point (about 0.03% false alarms), the new model catches 27.5% against 25%: the intervals overlap, so this is no clear gain. The gain comes from running at 0.1%, where it catches 39% of real swaps while flagging about 1 in 1,000 correct calls. v0.2 at threshold 0.83 could not be moved there without retraining, and it also could not read Java or calls with more than two arguments.

**Fixed test split** (read once): 4 of 9 real bugs caught (v0.2: 3 of 9), 0 of 9 fixes flagged, precision 1.0, F1 0.615, AUC 0.963; correct-call false-alarm rate 0.04%; synthetic swaps recall 39.1% at precision 0.999. With 9 bugs this split is a sanity check, not an estimate.

**Calibration.** Platt scaling on validation (a = 0.898, b = 0.040): expected calibration error on test 0.0071 before, 0.0040 after; Brier 0.081. Because these probabilities are computed on balanced pairs, a score at the threshold reads as about 99.7%, which overstates how often a flagged call is really wrong in normal code. The app therefore shows the empirical false-alarm count instead ("about 5 in 21,269 correct calls from projects the model never trained on scored this high").

**Earlier synthetic set.** On the 30 hand-written v0.2 regression pairs (`ml/evaluate.mjs`), the new model catches 19 of 30 swaps with 0 false alarms; v0.2 caught 24 of 30. Most misses score 0.995 to 0.996, just below the threshold, on pairs whose two parameter names share many letters (`latitude`/`longitude`).

## Limitations

- **It reads names.** A swap between `a` and `b`, or between `x` and `y`, has almost no evidence, so one-letter and generic names are rarely flagged. A call that looks reversed may be correct (an API with an unusual order, intentional transposition).
- **Definitions must be visible.** Same file for JS/TS/Python; same file or a recognised method signature for Java. Calls into libraries are not checked.
- **About 3 in 5 real swaps are missed** at the shipped threshold.
- **Small real-bug set.** 120 real bugs from two datasets; intervals are wide. Java dominates the fixed test split (7 of 9).
- **No JavaScript or TypeScript training bugs.** JS/TS use the same name features, but no real JS/TS swaps were available for evaluation.

## Why not ONNX, WebAssembly or quantisation

The model is 3.6 KB and one forward pass is a few hundred multiply-adds. ONNX Runtime Web alone ships several megabytes of WebAssembly, which would cost far more load time than it could save; quantising 3.6 KB saves nothing measurable. Plain JavaScript runs the same file in all three hosts with no build step.
