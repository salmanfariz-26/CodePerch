# CodePerch ML

The machine-learning part of CodePerch is one small model: it flags calls whose arguments look swapped. Everything else the review reports comes from parsers and rules in [`docs/engine.js`](../docs/engine.js), measured in the benchmark report.

- [Model card](MODEL_CARD.md): what the model is, how it was chosen, results and limits
- [Datasets](DATASETS.md): sources, licences, splits and leakage controls
- [Benchmark report](BENCHMARKS.md): accuracy of the static checks against ground truth, speed and size

**Short version.** Trained on real Java and Python code and real swap fixes from ManySStuBs4J and PySStuBs. Scored on 120 real bugs, each by a model that never saw its project, it catches 47 (39%) while flagging about 1 in 1,000 argument pairs from correct calls (about 1 in 400 whole calls). The v0.2 model caught 30 (25%) at a stricter 0.03%. At that stricter budget the two are about equal. It reads names only.

## Layout

| File | Job |
| --- | --- |
| `pipeline/download_datasets.sh` | Fetch ManySStuBs4J and PySStuBs from Zenodo and verify checksums |
| `pipeline/fetch_sources.py` | Fetch the source files behind each bug, plus a seeded corpus of other files |
| `pipeline/resolve_java.py` | Find the class files that define Java methods and constructors used in bugs |
| `pipeline/extract.py` | Parse definitions and calls (Python `ast`, a light Java parser) |
| `pipeline/build_dataset.py` | Build deduplicated candidates with a project-level split |
| `pipeline/names.py` | The 20 features. Must match `docs/pairs.js`; `tests/test_names.py` and `tests-web/checks.mjs` both check it |
| `pipeline/train_models.py` | Train and compare five models, pick on validation, export `docs/model.js`, write `results/metrics.json` |
| `pipeline/eval_rules.py`, `verify_argcount.py` | Measure the static checks against CPython, `symtable` and real bugs |
| `pipeline/eval_structure.py` | Measure the logic and complexity checks: branch counts against Python's `ast`, real bug/fix pairs, findings per 1,000 lines |
| `pipeline/eval_pycalls.py` | Measure the Python call check against an oracle built on `ast` and `inspect.Signature.bind`, for the current engine and a git ref |
| `pipeline/eval_project.py` | Measure the checks across files on installed multi-file projects: import resolution, oracle-checked findings, injected bugs, speed |
| `pipeline/run_engine.mjs`, `run_metrics.mjs`, `run_project.mjs` | Run the shipped engine from the Python scripts |
| `benchmark.mjs` | Speed, memory and size, old engine against new |
| `evaluate.mjs` | The 30-pair hand-written regression set kept from v0.2 |
| `results/` | The numbers quoted in the docs, as written by the scripts |

## Reproduce

Needs Python 3.11+, Node 22+, about 250 MB of disk, and a logged-in GitHub CLI (`gh auth login`) for the Python blob downloads. Nothing is uploaded.

```sh
python3 -m venv ml/.venv && ml/.venv/bin/pip install -r ml/requirements.txt
sh ml/pipeline/download_datasets.sh                       # about 200 MB from Zenodo
ml/.venv/bin/python ml/pipeline/fetch_sources.py          # about 5,800 files, resumable
ml/.venv/bin/python ml/pipeline/resolve_java.py
ml/.venv/bin/python ml/pipeline/build_dataset.py
ml/.venv/bin/python ml/pipeline/train_models.py           # under a minute on a laptop CPU
ml/.venv/bin/python ml/pipeline/eval_rules.py
ml/.venv/bin/python ml/pipeline/verify_argcount.py
ml/.venv/bin/python ml/pipeline/eval_structure.py
ml/.venv/bin/python ml/pipeline/eval_project.py         # see below
ml/.venv/bin/python ml/pipeline/eval_pycalls.py
node ml/benchmark.mjs
ml/.venv/bin/python -m pytest -q ml/tests
node tests-web/checks.mjs
```

`eval_project.py` reads projects already installed on the machine and downloads nothing. It uses the Python packages in `ml/.venv` (the ten measured were pip, pytest, pluggy, pygments, joblib, narwhals, packaging, scikit-learn, SciPy and NumPy; install the missing ones into the venv to match), npm next to the running `node` (override with `PERCH_NPM`), and the `zod` and `mongodb` sources in a `node_modules` folder given by `PERCH_TS_MODULES`. Projects that are not present are skipped and the report lists the ones used.

Seeds are fixed, so the same downloads give the same split and model. GitHub occasionally removes files, so a later fetch may get slightly fewer; the counts are printed. After retraining, review the diff in `docs/model.js` and rebuild the Mac app.

CodePerch never collects user code. Do not add a project's code to training without its owner's permission.
