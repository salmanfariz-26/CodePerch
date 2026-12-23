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

### Logic and complexity (3.4)

Script: `ml/.venv/bin/python ml/pipeline/eval_structure.py` (results in `results/structure.json`, a seeded sample of findings with surrounding code in `results/structure_sample.json`, kept out of git because it quotes third-party code).

**Branch count against Python's `ast`.** For every function in the fetched Python files that `ast` can parse, a reference count is 1 + `If`, `For`, `AsyncFor`, `While`, `IfExp`, `ExceptHandler`, `match_case`, each comprehension and its `if` clauses, and `BoolOp` values − 1, with nested functions left out. Of 74,205 functions, 74,053 were matched by name and line. The count is identical for **99.94%** and within one for 99.99% (Pearson r 0.9999). At the 16-branch threshold both flag the same 1,285 functions.

**Real bug fixes.** Each buggy and fixed statement of ManySStuBs4J (Java) and PySStuBs (Python), 136,936 pairs, is checked on its own (Python inside a function body). Most of these fixes are not logic mistakes of the kinds checked, so this measures direction and false alarms, not recall:

| Rule | Fires on the buggy line | Fires on the fix |
| --- | --- | --- |
| Value assigned to itself | 19 | 1 |
| Length compared with zero (`len(x) < 0`, `.length >= 0`) | 11 | 2 |
| Contradictory "not equal" with `or` / `\|\|` | 4 | 0 |
| Result thrown away | 1 | 1 |

Exact float comparison fired on 15 bugs and 22 fixes, all test asserts whose expected number changed. In a test an exact expected value is usually deliberate, so that rule now looks only at `if`, `while`, `return` and `?:` conditions.

**Noise on ordinary code**, 1,406,500 Python and 1,283,000 Java lines, per 1,000 lines:

| Rule | Python | Java |
| --- | --- | --- |
| Complex function (branches, nesting or length) | 1.06 | 0.72 |
| Three nested loops, O(n³) (info) | 0.049 | 0.025 |
| Case falls through | | 0.041 |
| Value assigned to itself | 0.023 | 0.001 |
| Collection changed while looping over it | 0.020 | 0.003 |
| Nested loop lookup, O(n²) / O(n × m) | 0.018 | 0.012 |
| `return` inside `finally` | 0.017 | 0.005 |
| Loop variable reused | 0.011 | 0.002 |
| All other new rules together | 0.009 | 0.007 |

A manual read of the seeded sample found real defects among the logic findings, for example removing from a `HashSet` inside its for-each loop, `del` on a dict while looping over its keys, a bare `sorted(...)` whose result is dropped, and `if ext == '.pkl' or '.pth':`. It also found deliberate cases the rules cannot tell apart from mistakes: fall-through register cascades with no comment, and nested lookups that are fine for small inputs. Nested lookups and triple nesting are therefore rated *possible*. Tuning before this pass cut the noisiest rules a lot (repeated condition from 0.86 to 0.001 per 1,000 Python lines; result thrown away from 0.36 to 0.001) by fixing their causes: comparing the masked text of strings, ignoring continuation lines, skipping loops over copies, and resetting bracket depth at statement ends in brace languages.

Not measured: recall of the logic rules (no labelled set of these bug kinds exists in the corpora), and JavaScript, which the corpus does not contain; the JS rules are covered by the unit checks only.

## Speed and size

Script: `node ml/benchmark.mjs [--base <git ref>]` (results in `benchmark.json`). Input: 26 real Python and Java files, 10,498 lines. Medians of 5 processes × 7 runs. Machine: Apple M5, 10 cores, 16 GB, Node 26.5, macOS. The baseline engine is loaded from git (v0.2, commit fbf9d89, by default; the 3.3 column comes from `--base` at the 3.3 merge).

| | v0.2 | 3.3 | 3.4 | 3.4 with JS parser |
| --- | --- | --- | --- | --- |
| Cold start: new process, load scripts, first review | 29 ms | 33 ms | 34 ms | 35 ms |
| of which script load | 0.6 ms | 1.2 ms | 1.5 ms | 3.7 ms |
| Warm review, 10,498 lines | 6.7 ms | 23 ms | 34 ms | 35 ms |
| Re-review after one file changed | n/a (always full) | 0.9 ms | **1.5 ms** (1 analysed, 25 reused) | 0.8 ms |
| Findings on this input | 3 | 20 | 27 | 27 |
| Model inference, features + score per pair | | 9.5 µs | 9.6 µs | |

Timings vary by a few milliseconds between runs. The 3.4 structure pass costs about 0.8 ms per 1,000 lines on the full corpus.

Node's own start-up is about 27 ms of each cold start. Heap figures move with garbage collection and are indicative only.

Download size of the review code: v0.2 10.7 KB; 3.3 engine 50.8 KB + pairs 11.2 KB + model 3.6 KB; 3.4 adds structure.js, 31.4 KB. The JavaScript parser (acorn 8.19.2, 248.5 KB unminified) is loaded only when a `.js`, `.mjs` or `.cjs` file is reviewed.

**What changed and why it is still fast.** 3.3 runs many more checks, which is why a full review costs 3.5 times as much. In the app that full cost is paid once: the worker stays alive and keeps a per-file cache keyed by a content hash, so while you edit, only the changed file is analysed again. The Mac app keeps one JavaScriptCore context for the same reason.

## Reproduce

```sh
ml/.venv/bin/python ml/pipeline/eval_rules.py
ml/.venv/bin/python ml/pipeline/verify_argcount.py
ml/.venv/bin/python ml/pipeline/eval_structure.py
node ml/benchmark.mjs
```

Both need the fetched corpus (see [README.md](README.md#reproduce)). Without it, `benchmark.mjs` falls back to the repository's own JavaScript and says so in its output.
