# Model card: argument-order classifier 3.3

## What it does

Given a call to a function whose definition is in view, the model scores each pair of arguments for "these two look swapped". It reads names only: the parameter names from the definition and the argument expressions at the call. A finding is raised when the best pair scores at or above the threshold. It never reads values, types or behaviour.

- **Languages:** JavaScript, TypeScript, Python, Java. Calls with 2 to 6 arguments, at most 6 pairs per call.
- **Where it runs:** in the browser's Web Worker, in Node, and in JavaScriptCore inside the Mac app. Same file, `docs/model.js`, everywhere.
- **Output in the app:** certainty is always *Possible*. Severity is high when, on held-out projects, fewer than 1 in 2,000 argument pairs from correct calls scored as high.

## Architecture

| | |
| --- | --- |
| Type | Multilayer perceptron, 19 inputs, one hidden layer of 16 ReLU units, sigmoid output |
| Features | 20 hand-built name-similarity features (token Dice, character-trigram Dice, prefix match, direct vs crossed alignment, arity). Listed in `docs/model.js` and `ml/pipeline/names.py` |
| Size | 3,625 bytes of JSON (weights, threshold, calibration, false-alarm table) |
| Inference | About 10 µs per argument pair for features plus score, in Node on an Apple M5 |
| Threshold | 0.997034, set on validation for a 0.1% false-alarm rate on argument pairs from correct calls |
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

| Model | Bugs caught | Recall | Fixes flagged (of 120) | False alarms on 68,096 correct argument pairs |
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

At v0.2's own operating point (about 0.03% false alarms), the new model catches 27.5% against 25%: the intervals overlap, so this is no clear gain. The gain comes from running at 0.1%, where it catches 39% of real swaps while flagging about 1 in 1,000 correct argument pairs. v0.2 at threshold 0.83 could not be moved there without retraining, and it also could not read Java or calls with more than two arguments.

**Fixed test split** (read once): 4 of 9 real bugs caught (v0.2: 3 of 9), 0 of 9 fixes flagged, precision 1.0, F1 0.615, AUC 0.963; correct-call false-alarm rate 0.04%; synthetic swaps recall 39.1% at precision 0.999. With 9 bugs this split is a sanity check, not an estimate.

**Calibration.** Platt scaling on validation (a = 0.898, b = 0.040): expected calibration error on test 0.0071 before, 0.0040 after; Brier 0.081. Because these probabilities are computed on balanced pairs, a score at the threshold reads as about 99.7%, which overstates how often a flagged call is really wrong in normal code. The app therefore shows the empirical false-alarm count instead ("about 5 in 21,269 correct argument pairs from projects the model never trained on scored this high").

**Earlier synthetic set.** On the 30 hand-written v0.2 regression pairs (`ml/evaluate.mjs`), the new model catches 19 of 30 swaps with 0 false alarms; v0.2 caught 24 of 30. Most misses score 0.995 to 0.996, just below the threshold, on pairs whose two parameter names share many letters (`latitude`/`longitude`).

## 3.8 investigation (model unchanged)

The request for 3.8 was to raise recall on the 120 real swaps without more false alarms, and to keep this model unless a new one is genuinely better. None was, so `docs/model.js` is the 3.3 model above. Everything here comes from `ml/pipeline/train_v38.py` (results in `ml/results/metrics_v38.json` and `metrics_v38_clean.json`): grouped 5-fold cross-validation over projects, the same folds as above, three seeds, and one threshold per model on the pooled held-out correct calls, so every model runs at the same measured false-alarm rate.

**Candidates.**

- **D**: this model, retrained per fold.
- **AFF**: learned token affinities. Every (parameter token, argument token) pair and every (callee token, position, argument token) is a hashed feature (16,384 slots). Written pairs count +1 and crossed pairs -1, so a call and its swap get opposite scores. Arguments also get a shape token: literal, call, constant and so on (`ml/pipeline/affinity.py`).
- **F / G**: D's features plus the AFF score, as an MLP / logistic regression. For training rows the AFF score comes from an inner split, so it is never fitted on its own row.
- **T**: D's features plus three declared-type features: both parameter types known; they differ; how much better the argument types fit crossed than written. Types come from Java signatures, Python annotations, literals and the nearest declaration of a plain name (`ml/pipeline/types_ctx.py`).
- **TF**: T, trained without synthetic swaps between parameters of different declared types (in typed code those mostly don't compile).

**Real bugs caught, of 120, at matched held-out false-alarm rates (mean of 3 seeds).**

| False-alarm rate | D (3.3) | AFF | F | G | T | TF |
| --- | --- | --- | --- | --- | --- | --- |
| 0.03% | 23.7 | 12.0 | 25.3 | 17.0 | 14.3 | 18.7 |
| 0.1% | 46.3 | 14.0 | 47.7 | 45.0 | 43.7 | 47.3 |
| 0.2% | 62.0 | 18.0 | 60.7 | 56.0 | 61.3 | 62.3 |
| 0.5% | 72.0 | 26.0 | 72.0 | 72.0 | 72.7 | 72.7 |

At 0.1%, against D on the same bugs (seed 33): F catches 3 that D misses and misses 4 that D catches; TF 6 and 5. One seed of D alone ranges from 46 to 47, and over the three seeds the spread is a few bugs, so none of these differences is a gain.

**Why types didn't help.** Among correct calls, 43% of argument pairs go to parameters of different declared types; among the 120 real swaps only 6 do. That is a strong signal, but D's false alarms at 0.1% were already mostly same-typed pairs: 11 of its 68 had different types. TF removes those 11, and at the same false-alarm rate the threshold then admits 11 same-typed pairs instead. Net: one bug.

**Why affinities didn't help.** Alone they catch 14 bugs at 0.1%. Token pairs learned on some projects rarely recur in others; the spelling features carry what does transfer.

**Whole calls.** A correct call counts as a false alarm if any of its pairs is flagged. A buggy call counts as caught if any pair is flagged, and as located if its highest pair is the swapped one. At a 0.1% false-alarm rate over 42,995 correct calls, D catches and locates 33 of 120 buggy calls and flags 8 of 120 fixed calls (seed 33). Every caught call was located.

**Label noise.** 142 calls labelled correct (38 of them in training) are identical to one of the real buggy calls: the same mistake left elsewhere in the project. With them left out of training and of the false-alarm count (`--clean`), D catches 56.0 of 120 on average at 0.1% (53 in seed 33 [35.6%, 53.1%]). TF catches 56.0 and F 54.3, so cleaning changes the measurement, not the ranking. Training D on the cleaned rows rather than the old ones, judged on the cleaned labels, gave 53, 58 and 57 against 53, 56 and 49 over three seeds: not consistent enough to retrain the shipped model on.

**Not tried.** JavaScript and TypeScript training data. Licensed code is at hand, but there are no real JS or TS swap bugs to measure against, and synthetic-swap recall is exactly the number this card warns against using alone.

## Limitations

- **It reads names.** A swap between `a` and `b`, or between `x` and `y`, has almost no evidence, so one-letter and generic names are rarely flagged. A call that looks reversed may be correct (an API with an unusual order, intentional transposition).
- **Definitions must be visible.** Same file for JS/TS/Python; same file or a recognised method signature for Java. Calls into libraries are not checked.
- **About 3 in 5 real swaps are missed** at the shipped threshold.
- **Small real-bug set.** 120 real bugs from two datasets; intervals are wide. Java dominates the fixed test split (7 of 9).
- **No JavaScript or TypeScript training bugs.** JS/TS use the same name features, but no real JS/TS swaps were available for evaluation.

## 3.8.1 data quality (model unchanged)

`ml/pipeline/audit_data.py` counts problems in the dataset; `ml/pipeline/eval_v381.py` re-measures after cleaning. Both read the git-ignored corpus and write counts only.

**The 142 suspect calls.** Every one is in the same project and split as the real bug it matches, and 132 are in a file with the same path: the corpus holds that file at a revision from before the fix, so the "correct" call is the buggy line. 104 were already evaluation-only duplicates and never trained on; the other 38, and their 38 synthetic twins, are dropped.

**Conflicting labels.** 330 identical candidates carry both labels. 250 are a synthetic swap that correct code writes in that order (both orders are normal for that callee); 251 such synthetic rows are dropped. 4 real bugs are, word for word, another entry's fix; those 4 pairs are dropped as ambiguous.

**Leakage.** 13 repository names appear under several owners (forks or mirrors); 5 of them were split across training and evaluation. 1,032 corpus calls in validation and test projects of that kind, and their synthetic twins, are left out of evaluation, and cross-validation now groups folds by repository name without the owner. Identical rows also recur across splits (2,733 validation corpus rows match a training row); these are common calls such as `assertEquals(expected, actual)` and are kept, but whole-call results leave out the 157 calls that contain a pair identical to one trained on in that fold. 24 identical files occur in several projects; `build_dataset.py` already keeps one copy.

**Protocol.** 5 folds grouped by repository name. For each test fold the next fold is the validation fold: models train on the other three, the threshold is set where the validation fold's correct calls reach the target false-alarm rate, and the test fold is scored once. Nothing about the test fold chooses a threshold. 3 seeds.

**Pair level** (116 real bugs left after cleaning, 67,026 correct pairs, target 0.1%):

| Model | Bugs caught (mean of 3 seeds) | Range | Measured false-alarm rate (argument pairs) |
| --- | --- | --- | --- |
| 3.3 architecture (shipped) | 55.3 of 116 (48%) | 55 to 56 | 0.109% |
| Declared types and type-aware swaps (3.8) | 55.0 of 116 (47%) | 53 to 57 | 0.101% |

At a 0.2% target: 63.7 and 66.0 bugs, at 0.195% and 0.182%. The difference is inside the seed-to-seed spread, and each per-seed 95% interval is about 0.39 to 0.57.

**Whole-call level** (41,646 correct calls, 116 buggy and 116 fixed calls): the call is flagged if its highest-scoring pair passes. At the 0.1% pair threshold, 55.3 buggy calls (shipped architecture) and 55.0 (types) are flagged and located on the right pair, 11.3 and 8.0 fixed calls are flagged, and 0.26% and 0.25% of correct calls are flagged (calls have several pairs, so the call rate is about 2.4 times the pair rate).

**Fixed test split, read once.** It has only 9 real bugs left, so it can rank nothing: the shipped model catches 4 of 9 (95% interval 0.19 to 0.73) at 0.021% of 9,499 correct pairs; the shipped architecture retrained on cleaned data gives the same; the types model with a validation-chosen threshold also catches 4 but at 0.20%, double its target, which shows its threshold transfers less well.

**Decision.** No candidate is reliably better at a comparable false-alarm rate, so `docs/model.js` stays the 3.3 model. The 46 to 47 of 120 reported for 3.8 used pooled held-out thresholds on uncleaned data; the 55 of 116 here is the better estimate, and most of the change comes from removing mislabelled calls that had been counted as false alarms.

**More real data.** No JavaScript or TypeScript swapped-argument bugs are in the evaluation yet. Candidates reviewed but not downloaded (each needs a license check of the upstream projects, and the downloads need approval): BugsJS (453 reproducible bugs in 10 Node.js projects, few argument swaps), TSBugs (633 TypeScript bug reports from 16 repositories, 2026), the DeepBugs JavaScript corpus (150,000 files, swaps are synthetic, so usable as correct code only), and PreciseBugs (multi-language, JS/TS share unknown).

## Why not ONNX, WebAssembly or quantisation

The model is 3.6 KB and one forward pass is a few hundred multiply-adds. ONNX Runtime Web alone ships several megabytes of WebAssembly, which would cost far more load time than it could save; quantising 3.6 KB saves nothing measurable. Plain JavaScript runs the same file in all three hosts with no build step.
