# CodePerch argument-order model

**Purpose.** Flag a plausible swap of two positional arguments when their names look more like the opposite parameters. The same model runs in the web worker and via JavaScriptCore on macOS. No remote inference, model runtime download or user training data is required.

## Training

Each row in [training.txt](training.txt) has two parameter names followed by two intended argument expressions. The 32 hand-authored rows are synthetic. For both parameter orders, the script creates an ordered example, a swap, a repeated value, two partially unknown cases and a fully unknown case. The result is 64 positive and 320 negative examples. They are related augmentations, not independent observations.

The extractor in [pairs.js](../docs/pairs.js) splits identifiers, normalizes a short list of aliases and computes Sørensen–Dice overlap. The logistic regression input has ten entries including the intercept, four parameter-to-argument similarities, the weaker reversed match, the stronger direct match, parameter and argument self-similarities across the pair and a duplicate flag. Batch gradient descent with L2 regularization fits the coefficients. A score below 0.83 suppresses a note. This internal threshold is uncalibrated. Never interpret the score as a real-world probability of a bug.

## What was measured

[The synthetic evaluation](evaluate.mjs) runs the name extractor, candidate parser and classifier on 30 additional naming examples. Each has one ordered and one swapped call. Names differ from training examples, but many inputs have similar overlap features. The 60 examples are a small regression test and cannot estimate accuracy in real repositories.

| Outcome | Count |
| --- | ---: |
| Swaps flagged | 24 |
| Swaps missed | 6 |
| Ordered calls flagged | 0 |
| Ordered calls left alone | 30 |

The model caught 80% of the injected swaps. It missed weakly related names such as numerator/denominator paired with a/b. An intentional argument reversal can also be flagged. Source language scope, shadowing, comments, strings, type annotations and nested calls may confuse the text parser. It only considers simple calls with two named values and one matching definition in a file. It cannot identify an author, detect all defects, generate answers or verify intent.

**Speed.** About 13 ms median for the web engine on 10,000 synthetic JavaScript lines on an Apple silicon Mac using Node 26. The benchmark uses three warmups and 30 measured runs on 100 files containing 2,500 simple calls with no findings. It excludes reading files, loading assets, worker setup, data transfer, rendering and any Ollama review. Run it on your device for a useful comparison.

## Reproduce

Run from the repository root with Node 22 or later. No npm packages are needed.

```sh
node ml/train.mjs --check
node ml/evaluate.mjs
node ml/speed.mjs
node tests-web/checks.mjs
```

To retrain after changing the training set, run `node ml/train.mjs` and review the diff in `docs/model.js`. Rebuild the Mac app after changes. Keep new real-world evaluations separate from development cases and obtain permission before using any project data. CodePerch never collects user code for training.
