# Benchmark report (3.3)

Every figure here is produced by a script in this repository and saved in `ml/results/`. Model accuracy is in the [model card](MODEL_CARD.md); this page covers the static checks and speed.

## Static checks against ground truth

Script: `ml/pipeline/eval_rules.py` (results in `rules.json`), run on the files fetched for training: 2,600 Python files (1.41 million lines) and Java files totalling 1.28 million lines.

### Python syntax check, compared with CPython's own parser

| Test | Result |
| --- | --- |
| Real files that `ast.parse` accepts | 2,581 files, **0 flagged** (0% false positives) |
| Real files that CPython rejects (Python 2 code) | 19 files, 0 flagged: these are missed |
| Same files with one injected mistake that CPython rejects | **2,296 of 2,297 detected** (99.96%) |
| Reported line within one line of CPython's | 2,292 of 2,297 |

By mistake type: dropped block colon 815/815, dropped closing bracket 864/864, extra indent 617/618. The injected mistakes are simple and realistic, not adversarial. The checker does not cover the full grammar: a Python 2 `print x` statement, for example, is not reported.

### Argument count ("Too many arguments", "Missing argument")

`ml/pipeline/verify_argcount.py` re-checks every *confirmed* finding with Python's `ast`: **20 of 20 agree**, 0 disagree. Calls through `self.` are rated *likely*, because a subclass may override the method elsewhere.

### Misspelled names (Python)

42 flags on real files. In 28 the flagged name is bound nowhere in the module according to `symtable` (a real NameError or a name from a star import); in 14 it is bound somewhere the checker did not see. That is 67% precision, so the check is rated *possible*.

### JUnit expected/actual order (new rule, Java)

Tested on the 118 real `assertEquals`/`assertSame`/`assertArrayEquals` swap fixes in ManySStuBs4J: flags **38 of the buggy calls** (32%) and 2 of the fixed calls (95% precision on the pairs). Rated *likely*, low severity.

### Noise on ordinary code

Across all fetched files the engine raises **2.3 findings per 1,000 lines** (6,218 in total): 1,629 confirmed (mostly repeated blocks of six lines or more), 3,976 likely, 613 possible. The most frequent are Python `except: pass` (0.78 per 1,000 lines), repeated blocks (0.59) and bare `except` (0.39). These are real patterns in that code, but whether each one matters needs a person.

## Speed and size

Script: `node ml/benchmark.mjs` (results in `benchmark.json`). Input: 26 real Python and Java files, 10,498 lines. Medians of 5 processes × 7 runs. Machine: Apple M5, 10 cores, 16 GB, Node 26.5, macOS. v0.2 is the engine on `main`, loaded from git.

| | v0.2 | 3.3 | 3.3 with JS parser |
| --- | --- | --- | --- |
| Cold start: new process, load scripts, first review | 29 ms | 33 ms | 34 ms |
| of which script load | 0.6 ms | 1.2 ms | 3.5 ms |
| Warm review, 10,498 lines | 6.7 ms | 23 ms | 23 ms |
| Re-review after one file changed | n/a (always full) | **0.9 ms** (1 analysed, 25 reused) | 1.5 ms |
| Findings on this input | 3 | 20 | 20 |
| Heap growth after review | 10.5 MB | 11 MB | 11 MB |
| Model inference, features + score per pair | | 9.5 µs | |

Node's own start-up is about 27 ms of each cold start. Heap figures move with garbage collection and are indicative only.

Download size of the review code: v0.2 10.7 KB; 3.3 engine 50.8 KB + pairs 11.2 KB + model 3.6 KB. The JavaScript parser (acorn 8.19.2, 248.5 KB unminified) is loaded only when a `.js`, `.mjs` or `.cjs` file is reviewed.

**What changed and why it is still fast.** 3.3 runs many more checks, which is why a full review costs 3.5 times as much. In the app that full cost is paid once: the worker stays alive and keeps a per-file cache keyed by a content hash, so while you edit, only the changed file is analysed again. The Mac app keeps one JavaScriptCore context for the same reason.

## Reproduce

```sh
ml/.venv/bin/python ml/pipeline/eval_rules.py
ml/.venv/bin/python ml/pipeline/verify_argcount.py
node ml/benchmark.mjs
```

Both need the fetched corpus (see [README.md](README.md#reproduce)). Without it, `benchmark.mjs` falls back to the repository's own JavaScript and says so in its output.
