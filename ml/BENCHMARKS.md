# Benchmark report (3.5.1)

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

### Python calls (3.5.1)

Script: `ml/.venv/bin/python ml/pipeline/eval_pycalls.py` (results in `ml/results/pycalls.json`). Input: the Python corpus and the ten installed packages, 5,721 files, 2.73 million lines. The oracle is independent of the engine: it reads each call with Python's `ast`, finds the definition the name refers to by counting every binding of it in each scope, compiles an empty stub with the same parameters and asks `inspect.Signature.bind` whether the call raises TypeError. It never runs the reviewed code.

**Findings on the unchanged code** (rule `py-arg-count`):

| | 3.5 | 3.5.1 |
| --- | --- | --- |
| Findings | 95 | 33 |
| Real (Python raises TypeError) | 16 | 33 |
| False (Python accepts the call) | 11 | 0 |
| Oracle cannot tie the name to one definition | 68 | 0 |

The 3.5 false findings came from names the old check took for a module-level function: parameters, nested definitions, methods of other classes. The first 3.5.1 run had 19 false findings of its own, all from triple-quoted string arguments that the text cleaner blanks out; the binder now counts them.

**Recall on injected bugs.** Calls the oracle resolves and accepts were changed once (sampled with a fixed seed, 300 per kind) and kept only if the oracle confirmed the change raises TypeError.

| Injected bug | 3.5 | 3.5.1 |
| --- | --- | --- |
| Extra positional argument | 216 / 300 (72%) | 294 / 300 (98%) |
| Last argument removed | 204 / 300 (68%) | 295 / 300 (98%) |
| Unknown keyword | 0 / 300 | 295 / 300 (98%) |
| Parameter given twice | 0 / 300 | 297 / 300 (99%) |

Misses are mostly calls to placeholder methods (body only `raise` or `pass`), which 3.5.1 skips on purpose because subclasses replace them, and calls in modules that rebind names through `exec` or `globals()`. A first version of the scope filter counted any mention of `sys.modules` or `globals()` as dynamic, which hid real calls in 11% of the cross-file cases (recall fell to 83.7%); only writes count now, and cross-file recall is back to 96.1%.

**Regression cases.** `tests-web/py-calls.json` holds 40 small cases (shadowing, closures, methods, every binding rule). `ml/tests/test_py_calls.py` runs each in CPython and checks that a TypeError happens exactly where the file says; `tests-web/checks.mjs` checks the engine against the same file.

### Across files (3.5)

Script: `ml/.venv/bin/python ml/pipeline/eval_project.py` (results in `ml/results/project.json`). Projects: the ten Python packages installed in `ml/.venv` (1.56 million lines), npm's own `lib` folder, the packages bundled inside npm with 8 or more source files, and the `zod` and `mongodb` sources from a local `node_modules`. Paths are relative to each project root, as a reviewer would open them.

**Import resolution.** For every Python import, a reference resolver applies Python's file rules (packages, relative levels, `sys.path` at site-packages) and the result is compared with the engine's.

| | Imports |
| --- | --- |
| In the project, engine found the same file | 12,611 (99.65%) |
| In the project, engine did not resolve it | 37 |
| In the project, statement not read | 7 |
| Outside the project, engine agreed | 11,928 |
| Outside the project, engine resolved it anyway | 1 |

**Findings on the real code**, each checked by an oracle: the venv's Python (`importlib`, `hasattr`, `inspect.signature().bind`) for Python, Node's `require` for CommonJS.

| Rule | Findings | Verdict |
| --- | --- | --- |
| Python imported name not found | 0 | |
| Python call into another file (argument count) | 0 | |
| JS imported name not found | 3 | all real: undici imports `kOriginalDispatch`, which `mock-symbols.js` never exports |
| Circular import | 8 Python, 4 TypeScript | not an error by itself; rated *possible*, kind Cleanup |

The first run had 28 false import findings and 13 false argument-count findings. Reading each one led to parser fixes (chained assignment, `type X =`, implicit module names, multi-line class bases, lambda and generator commas, multi-line strings, backslash-continued imports, ambiguous local aliases, vendored nested packages, compiled submodules). The 10 argument-count findings that were real all sat inside `pytest.raises(TypeError)` blocks, testing that the error happens, so those blocks are now skipped.

**Recall on injected bugs.** Seeded (`random.Random(34)`), at most 40 per kind per project. A mutation counts as found when a note with the expected rule appears on the mutated line.

| Injected bug | Found | Of | Recall |
| --- | --- | --- | --- |
| Python: misspell one imported name (drop or swap a letter) | 382 | 392 | 97.4% |
| JS: misspell one imported name | 151 | 155 | 97.4% |
| Python: add an argument to a call that already fills every parameter of a function in another file | 347 | 361 | 96.1% |

The first version of the "extra argument" mutation added arguments to calls that still had optional parameters free, which is valid code; the mutation now only touches calls that are already full. A first rerun found 327; the 34 misses were mostly in large test files with more than 400 calls through imported names, where the engine stopped recording calls. The cap is now 5,000 per file. Misses left: calls inside f-strings and inside dictionary keys (`numpy.f2py`), calls nested inside a call through an object (`self.native.f(g(x, None))`), and names rebound later in the calling file, which are skipped on purpose.

**Speed** (Node 26.5, Apple M5). Full review includes every in-file check; the link pass is the cross-file part.

| Project | Files | Lines | Imports linked | Full review | Link pass | Re-review after one edit |
| --- | --- | --- | --- | --- | --- | --- |
| pip | 404 | 134,554 | 1,814 | 1,378 ms | 9.4 ms | 23.9 ms |
| pygments | 343 | 128,789 | 846 | 732 ms | 6.0 ms | 23.8 ms |
| narwhals | 170 | 57,081 | 1,244 | 614 ms | 9.3 ms | 16.7 ms |
| scikit-learn | 675 | 392,350 | 3,659 | 5,377 ms | 94.5 ms | 261.8 ms |
| SciPy | 984 | 531,394 | 2,848 | 14,005 ms | 65.1 ms | 140.5 ms |
| npm bundled packages | 801 | 124,338 | 1,302 | 1,089 ms | 3.6 ms | 25.0 ms |
| zod | 241 | 53,347 | 364 | 615 ms | 3.3 ms | 11.5 ms |
| mongodb | 131 | 40,372 | 1,181 | 293 ms | 4.2 ms | 10.6 ms |

The apps cap a folder at 400 files and 4 MB, so the largest projects here are beyond what they open at once; they are included to show how the link pass scales.

**Limits.** JavaScript and TypeScript calls are checked by the model only, not for argument count (default parameters, overloads and rest parameters make arity unreliable without types). Java gets the model on constructors and static methods only. Compiled modules, generated code and names created at run time cannot be seen; those modules are skipped rather than guessed. Path aliases from `tsconfig.json` and package `exports` maps are not followed. Unused exports are not reported: in libraries most exports are used by other projects, so the finding would be noise.

## Feedback learning (3.6)

Simulated users on real findings (`node ml/pipeline/eval_feedback.mjs`, results in `ml/results/feedback.json`). 440 projects, 7,677 findings, 49 rules, 300 users, 15 reviews each. Each user has a hidden usefulness per rule, drawn independently of certainty and severity, with a personal part and a like or dislike for some kinds. A user reads the top 8 and gives feedback on each with probability 0.6. These are not real users: there is no real feedback data yet.

| Method | First review | Review 5 | Review 15 | Reviews 2 to 15 | Top-5 usefulness |
| --- | --- | --- | --- | --- | --- |
| engine order (baseline) | 0.813 | 0.806 | 0.801 | 0.805 ± 0.008 | 0.669 |
| vote ratio per rule | 0.813 | 0.853 | 0.867 | 0.858 ± 0.006 | 0.721 |
| Beta posterior per rule | 0.813 | 0.852 | 0.866 | 0.858 ± 0.006 | 0.720 |
| Beta posterior, rule + kind (shipped) | 0.813 | 0.850 | 0.869 | 0.861 ± 0.006 | 0.724 |
| Thompson sampling, rule + kind | 0.812 | 0.841 | 0.863 | 0.854 ± 0.006 | 0.717 |
| online logistic regression | 0.813 | 0.854 | 0.863 | 0.856 ± 0.006 | 0.719 |

Paired differences (shipped minus other, same users, reviews 2 to 15):

| Compared with | Mean | 95% interval | Users better / worse |
| --- | --- | --- | --- |
| engine order (baseline) | +0.0563 | ±0.0056 | 272 / 28 |
| vote ratio per rule | +0.0036 | ±0.0023 | 165 / 133 |
| Beta posterior per rule | +0.0038 | ±0.0023 | 170 / 127 |
| Thompson sampling, rule + kind | +0.0077 | ±0.0027 | 199 / 101 |
| online logistic regression | +0.0055 | ±0.0026 | 183 / 115 |

No method pushed a pinned finding (confirmed or high severity) out of the top 8: 0 of 9,221 cases. Weights are recomputed from the stored votes, so undo is exact. At the 3,000-vote cap: ranking 400 findings 0.58 ms p50 (1.25 ms p95), explanations 0.57 ms, recording a vote 0.39 ms; the stored state is 238 KB. With 300 votes: 0.05 ms and 24 KB. `feedback.js` is 8.4 KB.

## Semantics on the syntax tree (3.7)

The new checks in `docs/semantic.js` were compared with two references that are never shipped: the TypeScript 5.9.3 compiler (strict, `noImplicitReturns`, `allowUnreachableCode: false`, one program per package) and Python's own `ast`. Files: 466 TypeScript files (108,528 lines) from 16 packages installed in a local project, and 2,581 real Python files (1.39 million lines) from the corpus. Results in `ml/results/semantic.json` and `semantic_py.json`.

**Syntax.** No false syntax errors: @babel/parser and the compiler agreed on all 466 clean files (0 errors from either). On 200 syntax errors injected into real files and confirmed by the compiler, CodePerch found all 200, 181 of them (90.5%) within one line of the compiler's position.

**Clean code, against the compiler.** Findings on unchanged files, compared line by line with the matching compiler diagnostics (7027 unreachable, 7030 not all paths return, 2367 and 2678 no overlap, 2801 and 1345 Promise and void checks):

| Check | Both | CodePerch only | Compiler only |
| --- | --- | --- | --- |
| Unreachable code | 1 | 0 | 0 |
| Missing return | 0 | 0 | 1 |
| Constant comparison | 0 | 0 | 0 |
| Promise misuse | 0 | 0 | 0 |
| Result of a function that returns nothing | 0 | 0 | 0 |

The first version reported 21 missing returns the compiler didn't. Reading them gave two bugs and three intended shapes: a try with `finally` and no `catch` was treated as completing even when its block always returned, callbacks with early `return f()` exits are used for their effects, search loops at the end of a function mean "not found", a final `assertNever(x)` never returns, and in TypeScript a switch with no default whose cases all return is exhaustive over a union type. Fixing and excluding these removed all 21. The remaining compiler-only case is a function whose declared return type includes `undefined`, which the compiler still flags and CodePerch accepts. The same comparison including the author's own TypeScript projects (654 files, 127,629 lines; counts only, no code or paths kept) gave the same table.

**Injected mistakes.** Each is placed in a real file. For the first two, a mutation counts only if the compiler then reports it on that line; the last two have no compiler check, so they are built so that the mistake is certain.

| Mistake | Cases | Found on the line | Recall |
| --- | --- | --- | --- |
| Statement after return or throw (compiler confirmed) | 200 | 200 | 100% |
| Last return of a value-returning function removed (compiler confirmed) | 126 | 103 | 81.7% |
| `let x = expr;` followed by a new `x = expr;` (dead store) | 200 | 179 | 89.5% |
| All value returns of a local function emptied, result used (void result) | 115 | 101 | 87.8% |
| Python: statement after return, raise, continue or break (`ast` confirmed) | 300 | 300 | 100% |

All 23 missed returns, read one by one (some functions were picked more than once), are in the shapes excluded above: callbacks with an early `return f()` (15 cases in two files) and functions that end in a loop once the last return is removed (8, in two functions). Excluding the end-of-function loop cost 6 points of recall (88.1% without it) and saved 2 false alarms on clean code, measured before the switch exclusion was added. All 21 missed dead stores are variables that a closure reads later, which CodePerch treats as a possible read at any time. For void results, CodePerch reported the emptied function in all 115 files, but in 14 not at the call the test expected; why is not yet explained (a reduced copy of one of those files reports both calls).

**Python against `ast`.** 34 unreachable statements on clean files agree with `ast`, 0 are CodePerch only, and 8 are `ast` only: 2 are a lone `pass` after a `raise` (skipped on purpose), 3 are string literals after a `return` (the engine masks strings, so it never sees them; they hold commented-out text), and 3 are not yet explained.

**Real JavaScript, read by hand.** The JS checks were run on 11,283 JavaScript files (1.31 million lines) in the same local `node_modules` and every finding was read. Missing returns are not checked in plain JavaScript: an early version gave 1,385 there, mostly intended `undefined`. Generators were excluded from the void-result check (7 false alarms), and `var r = void 0` stopped counting as a dead store. What remains: 17 unreachable statements (the 9 read in detail are correct: 8 copies of one bundled scheduler with code after a labelled break, and a switch whose every case returns or throws), 4 constant comparisons (correct: a template file compares a placeholder constant that the build replaces) and 1 Promise used as a condition (`!pathExists(...)` without `await` in a bundled test-runner chunk, a real bug).

**Cost.** The checks themselves take 9.6 ms per 1,000 lines on the TypeScript files and 7.1 ms on the JavaScript files, parsing included. In a full review of the repository's own JavaScript (2,877 lines, warm, median of 5), the semantic step adds 45 ms (60 ms without it, 105 ms with it). In 3.7 plain JavaScript files were parsed twice, by acorn for the syntax check and by @babel/parser for the tree; 3.7.1 parses them once (below).

**Review fixes: data flow.** The same comparison after the data-flow pass, with three more injected mistakes. Clean code, against the compiler: 0 Promise, uninitialized, null or constant-comparison findings that the compiler doesn't also report. The first run had 39 Promise findings the compiler didn't report, all from zod's own `.catch()` method; `.catch()` now counts only on a known Promise. One uninitialized finding was a `let x!: T` declaration, now respected.

| Mistake | Cases | Found on the line | Recall |
| --- | --- | --- | --- |
| `await` removed where the result is then tested or read (compiler confirmed, 2801 or 2339) | 82 | 43 | 52.4% |
| `let x = expr` started at `null` right before `x.prop` | 24 | 24 | 100% |
| `let x = expr` left without a value right before `x.prop` | 25 | 25 | 100% |

The 39 missed awaits come from 9 distinct places, each injected several times: 3 await a value that isn't a call, 4 call a method on `this` or another object whose Promise type isn't visible in that file, and 2 call a local function, which is not yet explained. Imported functions are resolved only when the whole project is reviewed, which this single-file comparison doesn't do. Removing an initializer couldn't be confirmed by the compiler: on these files every candidate `let` lacks a declared type, and then TypeScript reports an implicit `any` instead.

On the 1.31 million lines of real JavaScript the new checks report 32 constant comparisons, 5 uninitialized variables, 2 null reads and 1 Promise condition. Read by hand: the null reads are a module variable that is never assigned (Next.js `get-params.js`); constant comparisons include a dead `if (serverChildren !== null)` inside the `else` of the same test and an `iconMarkIndex === -1` test right after `let iconMarkIndex = -1`; one uninitialized variable is a real bug (sharp passes `sigma` to its error message while it is still undefined, where `options.sigma` was meant). Before fixes, the first run reported 290 maybe-null reads, 71 uninitialized variables and 81 Promise findings. Causes found: loop variables of `for (let k of ...)` taken as unassigned, narrowing not applied to variables of an enclosing function, properties set on a Promise (the React thenable pattern), and results that are null only sometimes but guarded in ways the analysis doesn't follow (that check was removed).

**Cost.** On a fixed input of 74 files (25,560 lines: zod and mongodb TypeScript plus the repository's JavaScript), a full warm review went from 401 to 416 ms (v3.7) to 460 to 470 ms with the data-flow pass, three runs each.

**Gaps.** No type inference: a Promise is recognised only from `async` on a function CodePerch can see, and values only from `const` declarations with a literal. Methods are matched only through `this.` in the same class. Imported facts work for named exports of functions, not for class methods or re-exported objects. The checks are compared with a compiler, not with real bug reports, so their value on real mistakes is not measured yet.

## Speed and size

Script: `node ml/benchmark.mjs [--base <git ref>]` (results in `benchmark.json`). Input: 26 real Python and Java files, 10,498 lines. Medians of 5 processes × 7 runs. Machine: Apple M5, 10 cores, 16 GB, Node 26.5, macOS. The baseline engine is loaded from git (v0.2, commit fbf9d89, by default; the 3.3 column comes from `--base` at the 3.3 merge).

| | v0.2 | 3.3 | 3.4 | 3.5 | 3.5.1 | 3.7 |
| --- | --- | --- | --- | --- | --- | --- |
| Cold start: new process, load scripts, first review | 29 ms | 33 ms | 34 ms | 35 ms | 36 ms | 41 to 44 ms |
| of which script load | 0.6 ms | 1.2 ms | 1.5 ms | 2.1 ms | 2.3 ms | 9.0 to 9.9 ms (with both parsers) |
| Warm review, 10,498 lines | 6.7 ms | 23 ms | 34 ms | 39 ms | 39 ms | 39 to 41 ms |
| Re-review after one file changed | n/a (always full) | 0.9 ms | 1.5 ms | 1.1 ms | **1.4 to 1.9 ms** (1 analysed, 25 reused) | 1.35 to 1.55 ms |
| Findings on this input | 3 | 20 | 27 | 27 | 27 | 27 |
| Model inference, features + score per pair | | 9.5 µs | 9.6 µs | |

This input is Python and Java, so the 3.7 column shows the cost of loading the parsers (the benchmark loads both; the app loads them only for JavaScript or TypeScript files) and not of the new checks, which are measured above. On the repository's own JavaScript, v3.6 and 3.7 were run on the same 2,877 lines in the same process setup: 300 to 321 ms for v3.6 and 104 to 107 ms for 3.7 (warm, median of 5, three runs each), because of the `structure.js` pattern fix.

Timings vary by a few milliseconds between runs. The 3.4 structure pass costs about 0.8 ms per 1,000 lines on the full corpus.

Node's own start-up is about 27 ms of each cold start. Heap figures move with garbage collection and are indicative only.

## 3.7.1: one parser, path aliases, boundaries

**Parsers.** `ml/pipeline/eval_js_parsers.mjs` runs acorn and @babel/parser over every `.js`, `.mjs` and `.cjs` file under a local node_modules folder (11,700 files, 1.68M lines; minified and 400 KB+ files skipped), then over 2,000 syntax errors injected into files both accept (nine kinds of edit; edits that stayed valid don't count). Results in `ml/results/js_parsers.json`.

| | acorn | @babel/parser |
| --- | --- | --- |
| Clean files rejected | 14 | 10 |
| Injected errors found | 2,000 | 2,000 |
| Reported within one line of the edit | 1,739 | 1,722 |
| Time per 1,000 lines | 1.09 ms | 0.79 ms |

Both reject the same 10 files (9 on the same line). The 4 more acorn rejects are test files that `return` at the top level, which Node allows in CommonJS. Before the script fallback Babel also rejected one old test file using `with` in module mode, and missed 4 of the injected errors.

**Constructed mistakes, against the same TypeScript files as 3.7.** `a[a.length - 1]` changed to `a[a.length]`, or a reverse loop's start changed from `a.length - 1` to `a.length`: 39 cases, 39 found on the line. `mid = (a + b) / 2` with its parentheses removed: no candidates in these files, so it is covered only by the tests. On the 1.31M lines of real JavaScript the boundary and arithmetic checks report nothing; the division check first reported 74 cases, all the deliberate -0 test (`x === 0 && 1 / x < 0`), now skipped.

**Speed.** The same fixed input as the 3.7 review fixes (74 files, 25,560 lines), full warm review, median of 7 runs alternating the versions: v3.7 428 ms; v3.7 with the review fixes 460 to 470 ms; v3.7.1 461 ms. Parsing once saved about 20 ms; folding the boundary checks into an existing walk instead of a separate one saved about 20 ms more. Cold review: v3.7 632 ms, v3.7.1 655 ms.

## 3.8: swapped-argument model investigation

Summary only; the full tables are in ml/MODEL_CARD.md, "3.8 investigation". Grouped 5-fold cross-validation over projects, 3 seeds, one threshold per model on pooled held-out argument pairs from correct calls. Real bugs caught of 120 at a matched 0.1% false-alarm rate (mean): shipped architecture 46.3, with learned token affinities 47.7, with declared types and type-aware synthetic swaps 47.3, affinities alone 14.0. Whole calls at 0.1% of 42,995 correct calls: 33 of 120 buggy calls caught and located, 8 of 120 fixed calls flagged. Leaving out 142 correct-labelled calls that are identical to a real buggy call raises the shipped architecture to 56.0 of 120. The model is unchanged. `ml/.venv/bin/python ml/pipeline/train_v38.py --seeds 3 [--clean]` reproduces it in about 2.5 minutes per run.

Download size of the review code: v0.2 10.7 KB; 3.3 engine 50.8 KB + pairs 11.2 KB + model 3.6 KB; 3.4 adds structure.js, 31.4 KB; 3.5 adds project.js, 43.6 KB (66.5 KB in 3.5.1 with the scope reader, binder and JS shadow ranges). The JavaScript parser (acorn 8.19.2, 248.5 KB unminified) is loaded only when a `.js`, `.mjs` or `.cjs` file is reviewed. 3.7 adds semantic.js, 35.5 KB, and @babel/parser 7.29.8, 513.4 KB unminified, loaded only when a JavaScript or TypeScript file is reviewed.

**What changed and why it is still fast.** 3.3 runs many more checks, which is why a full review costs 3.5 times as much. In the app that full cost is paid once: the worker stays alive and keeps a per-file cache keyed by a content hash, so while you edit, only the changed file is analysed again. The Mac app keeps one JavaScriptCore context for the same reason.

## Reproduce

```sh
ml/.venv/bin/python ml/pipeline/eval_rules.py
ml/.venv/bin/python ml/pipeline/verify_argcount.py
ml/.venv/bin/python ml/pipeline/eval_structure.py
ml/.venv/bin/python ml/pipeline/eval_project.py
ml/.venv/bin/python ml/pipeline/eval_semantic_py.py
PERCH_NPM=<node_modules with typescript> node ml/pipeline/eval_semantic.mjs
node ml/benchmark.mjs
```

`eval_semantic.mjs` reads TypeScript sources from an installed `node_modules` (set `PERCH_NPM`), and `PERCH_TS_DIRS` adds your own projects, reported as counts only. The others need the fetched corpus (see [README.md](README.md#reproduce)). Without it, `benchmark.mjs` falls back to the repository's own JavaScript and says so in its output.

## 3.8.1: stabilization

**False alarms on real code.** Whole engine, 3.8 against 3.8.1, on 3,000 JavaScript and TypeScript files from installed packages and 1,263 Python corpus files. New findings: 68 `for k in d.keys():` cleanups and 7 `range(len(x) + 1)` loops, all on loop header lines that 3.8 skipped, and checked by hand as correct. "Loop runs one step too far" gained 3 hits on path parsers that use `i === length` as an end marker; the rule now skips loops whose body compares the index with the length, and the 3 are gone. "Repeated block" moved by line shifts (+18, −13). Two new "Code built from text is executed" hits are on Python `for` headers that sort with `key=lambda p: eval(...)`, which is a real `eval`. On 11,283 real JavaScript files (1.31 million lines), the semantic checks give the same counts as 3.8: 32 constant comparisons, 17 unreachable code, 5 uninitialized, 2 null reads, 1 Promise misuse.

**Audit of tricky inputs.** 36 hand-written cases over nested scopes, async code, imports, control flow and arithmetic; 3 were wrong in 3.8 (a Promise compared with `undefined`, `Math.floor(lo + hi / 2)`, an async arrow in a class field) and are fixed. A 3,000-deep array literal and 800 nested `if` blocks review without error.

**Speed and memory** (Node 26, Apple M5, one process per run, median of 5 warm runs):

| Input | Version | Load scripts | First review | Warm review | One file edited | Nothing changed | Heap after review |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 74 files, 25,570 lines | 3.7 | 12 ms | 588 ms | 444 ms | 9 ms | 7 ms | 13.5 MB |
| 74 files, 25,570 lines | 3.8.1 | 13 ms | 614 ms | 487 ms | 9 ms | 8 ms | 12.2 MB |
| 400 files, 90,194 lines | 3.7 | 8 ms | 1,389 ms | 1,201 ms | 22 ms | 20 ms | 26.3 MB |
| 400 files, 90,194 lines | 3.8.1 | 9 ms | 1,500 ms | 1,249 ms | 26 ms | 24 ms | 31.6 MB |

The 400-file input is the web edition's file limit, made of mongodb, zod, @babel/core, vitest and Next.js server sources. Process memory (RSS) stayed at 187 to 233 MB for both versions. In Chromium with the cache off (median of 5), the page loads in 16 ms from a local server and the demo review appears about 100 ms after the click, with a 3.0 MB page heap, the same as 3.7.

**Release pass.** Suggested corrections are audited separately from detection: on the same 4,263 files, all 833 suggestions shown kept every string literal, comment and the line's indentation, and each was re-parsed with the file. On the released 3.8.1 the same audit shows 832 suggestions, all clean: the final correction pass removed one false alarm (`x is QuerySet`) together with its suggestion. Checking suggestions costs one parse per suggestion (at most 12 per file): the 74-file warm review went from 463 to 502 ms; the 400-file input was unchanged (1,276 and 1,261 ms). Python: 400 real corpus files (300,394 lines), full warm review 17.8 s before the long-statement fix and 4.6 s after; the slowest single file went from 5,751 ms to 65 ms. Findings on 2,434 Python files are identical before and after that fix.
