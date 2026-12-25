# Datasets

CodePerch 3.3 learns from real bug fixes and real code. Nothing in this repository was trained on user code, and the app never collects any.

## Used

| Dataset | What it gives | Size used | Licence |
| --- | --- | --- | --- |
| [ManySStuBs4J](https://zenodo.org/records/3653444), `sstubsLarge` | Single-statement Java bug fixes mined from 1,000 Maven projects, with commit, file, line and bug pattern | 63,923 fixes, of which 612 are `SWAP_ARGUMENTS` across 116 projects | CC BY 4.0 |
| [PySStuBs](https://zenodo.org/records/4589607), `pysstubs.csv` | Single-statement Python bug fixes from popular projects, with commit, file blob ids and pattern | 73,013 fixes, of which 336 are `Same Function Swap Args` | CC BY 4.0 |
| Source files from the projects those datasets name | Real, correctly ordered calls (negative examples) and the definitions behind each real bug | 5,757 files fetched, 191 unavailable | Each project's own licence |

Checksums of the downloaded archives, so a rerun can confirm it read the same data:

```
5da7d44c3238ee9f69b897b1fc69e8d0e251cff584b57098aae022d962148bc2  sstubsLarge
ac58971a44cf88037cb47cb1fa43ef4e14a4dccafcfe5f9c3b551320b989bc23  pysstubs.csv
```

**Attribution.** ManySStuBs4J: R.-M. Karampatsis and C. Sutton, *How Often Do Single-Statement Bugs Occur? The ManySStuBs4J Dataset*, MSR 2020. PySStuBs: A. V. Kamienski, L. Palechor, C.-P. Bezemer and A. Hindle, *PySStuBs: Characterizing Single-Statement Bugs in Popular Open-Source Python Projects*, MSR 2021. Both are used under CC BY 4.0; the model in `docs/model.js` is a derived work.

**What is redistributed.** Only the trained weights (3.6 KB) and a small table of aggregate scores. The downloaded datasets and fetched source files stay in `ml/data/raw/`, which is git-ignored. `ml/data/parity.json` holds 200 feature vectors (numbers and short identifier names) so the tests can check that Python and JavaScript compute the same features.

## How examples are built

1. **Real bugs and fixes.** For each swap bug, the buggy and fixed statements are parsed, the swapped call is located and its parameter names are looked up: in the same file, or for Java, in the class file found through imports or the package directory at the parent commit (`resolve_java.py`). 200 bugs resolve; 120 remain after removing duplicates (89 train, 22 validation, 9 test). The fixed call of each bug is kept as a matched negative.
2. **Correct calls.** Every call to a function defined in the same file of the fetched corpus is a negative example (68,096 calls).
3. **Synthetic swaps.** Each correct call is also swapped (the DeepBugs recipe) to give the model enough positives. Synthetic examples are used for training and reported separately; they are never mixed into the real-bug numbers.

Since 3.8 every row also carries `call`, an id shared by the pairs of one call, and `types`: the declared classes of both parameters and both arguments, or '' when unknown (`ml/pipeline/types_ctx.py`). Rows that exist only for whole-call metrics have `eval_only: true` and are never trained on or counted in pair-level numbers: pairs dropped as duplicates, and the other pairs of each real buggy or fixed call. The rows used for training are byte-for-byte the 136,432 rows of 3.3.

## Leakage controls

- **Project-level split.** A project's whole history goes to one split, chosen by a hash of its name: 70% train, 15% validation, 15% test (619 / 128 / 117 projects). A model is never scored on code from a project it trained on.
- **Deduplication.** Identical files are fetched once (content hash), and identical candidates (callee, parameters, arguments, label) are kept once.
- **Grouped cross-validation.** The fixed test split has only 9 real bugs, too few to say much. Every model is therefore also scored with 5-fold cross-validation grouped by project, so each of the 120 real bugs is scored by a model that never saw its project.
- **Thresholds come from validation only.** The test split is read once, after the model and threshold are fixed.

## Considered and not used

| Dataset | Why not |
| --- | --- |
| TSSB-3M | 912 MB download for the same kind of single-statement fixes; ManySStuBs4J and PySStuBs already cover both target languages with commit-level metadata |
| Defects4J | Needs full project checkouts and test harnesses; 835 bugs, few of them argument swaps |
| BugsInPy | Same reason as Defects4J: built for test-based repair, needs per-project environments |
| Py150 | Parsed ASTs for code completion, with no bug/fix pairs |
| CodeXGLUE (defect detection, code refinement) | C functions and abstracted Java (identifiers replaced by `VAR_1`), which removes the names this model reads |

## Reproducing

See [README.md](README.md#reproduce). Fetching uses public GitHub endpoints; Python blobs are read through the GitHub API with the user's own `gh` login, which is never printed or stored.

## 3.8.1 cleaning

`ml/pipeline/eval_v381.py` applies these at evaluation time; `candidates.jsonl` itself is unchanged, so 3.3 to 3.8 results stay reproducible. Dropped: 38 corpus calls that are the buggy line at an earlier revision (and their 38 synthetic twins), 251 synthetic swaps that correct code writes in that order, 4 real bug/fix pairs whose bug is another entry's fix, and, from evaluation only, 1,032 corpus calls (and twins) in validation or test forks of a training repository. Counts by category: `ml/results/data_audit.json`. No new third-party data was added.
