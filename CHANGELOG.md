# Changelog

## 3.5

Cross-file understanding for Python, JavaScript, TypeScript and Java, in a new module (`docs/project.js`) shared by the web worker, the Mac app and Node. A project review now links every file's imports to the files they name, then checks what crosses that boundary.

### Across files

- **Imported names that don't exist** (Python and JS/TS), with the closest real name: `from .shapes import aera` gives "Did you mean area?". A missing default export is called out separately. Modules that build their names at run time (`__getattr__`, `globals()`, `__all__.append`, star imports that can't be followed, computed `module.exports[...]`) are skipped.
- **Calls into another file** (Python): too many arguments, missing arguments and unknown keyword arguments, checked against the real definition, including class constructors (from `__init__`), `import pkg.mod as m; m.f(...)` and `from pkg import mod; mod.f(...)`. Decorated functions, `*args` calls and names rebound in the calling file are skipped.
- **Swapped arguments across files** (Python, JS/TS, Java constructors and static methods): the trained model now scores calls to functions defined in other files.
- **Circular imports**: files that import each other when they load, one note per cycle naming every file in it. Imports inside functions and type-only imports don't count.
- Every cross-file finding points to the other file. In the web app its code appears under the call ("applyDiscount in src/cart.ts, line 24"); copied notes include the location. The status line counts imports linked.

### Measured

- Python import resolution agrees with Python's own file rules on 12,611 of 12,655 in-project imports (99.65%) across ten installed packages (pip, pytest, pluggy, pygments, joblib, narwhals, packaging, scikit-learn, SciPy, NumPy; 1.56 million lines).
- Recall on bugs injected into those real projects: misspelled imported names 382 of 392 (97.4%) in Python and 151 of 155 (97.4%) in JS; an extra argument added to a call into another file 347 of 361 (96.1%).
- On the unchanged real code, no Python import or argument-count finding remains; three JS findings remain and all three are real (undici's mock files import `kOriginalDispatch`, which its symbols file never exports). 12 circular imports were reported and are documented as design notes, not errors.
- The link pass takes 0.1 to 95 ms per project (scikit-learn, 675 files, 392,000 lines). Re-review after one edit: under 30 ms on projects up to 400 files, up to 262 ms on the three largest.

### Fixes

- Python imports continued with a backslash are read in full.
- Arguments that hold a lambda with several parameters, a generator with a tuple target, a multi-line string or a trailing comment are counted correctly.
- Calls inside `pytest.raises(TypeError)` or `assertRaises(TypeError)` blocks are not reported, and reflected operators (`__rmul__` and friends) no longer trigger the argument-order model.
- Every file in a project is read before the finding list is cut to 300, so cross-file checks see the whole project.

### Apps

- Web: linked code excerpt, "imports linked" in the status line, a "How it works" paragraph, and the demo now includes a swap across two files.
- Mac: cross-file findings come through the same folder scan. Version 3.5.0.

## 3.4

Logic and complexity detection for Python, JavaScript, TypeScript and Java, in a new module (`docs/structure.js`) shared by the web worker, the Mac app and Node. Two new finding kinds, **Logic** and **Complexity**.

### Logic

- Conditions that are always true or always false: `x == 'a' or 'b'`, `x != a || x != b`, `x == 1 && x == 2`, `len(x) < 0`, `.length >= 0`.
- Chained comparisons in JavaScript (`a < b < c`), misspelled `typeof` strings (confirmed, with the closest valid name), a condition repeated in one if/elif chain, a switch case that falls through without a comment, a value assigned to itself, results thrown away (`s.strip()`, `sorted(xs)` on their own line, an unused `map`), exact comparison with a decimal, `return` inside `finally`.
- Loops: an inner loop that reuses the outer loop's variable, and a list or map changed while it is being looped over.
- Earlier rules that describe wrong logic (assignment in a condition, self and NaN comparison, `is` with a literal, off-by-one loops, `indexOf > 0`, lost return values, unreachable code) now carry the Logic kind.

### Complexity

- Per function: branch count (cyclomatic complexity), nesting depth and length. A note appears at 16 or more branches, 5 or more levels of nesting, or more than 120 lines.
- Nested loops that search one collection for a match from another, with their growth (O(n²) or O(n × m)); three loops over collections (O(n³)); recursion that calls itself twice on smaller input without a cache (exponential).

### Measured

- The branch count matches a reference computed with Python's own `ast` on 99.94% of 74,053 real functions (Pearson r 0.9999), and the "complex function" note agrees on all 1,285 functions at the threshold.
- On 136,936 real one-line bug fixes (ManySStuBs4J, PySStuBs), the rules that fire do so on the buggy line far more often than on the fix: self-assignment 19 to 1, length compared with zero 11 to 2, contradictory "not equal" 4 to 0.
- On 2.7 million lines of ordinary real code the new logic rules raise about 0.07 findings per 1,000 lines; complexity notes about 0.95, almost all of them long or branchy functions. Details and limits in `ml/BENCHMARKS.md`.
- A full review of 10,498 lines takes 34 ms (3.3: 23 ms). Re-review after one file changes stays near 1 ms.

### Fixes

- Strings continued with a trailing backslash no longer confuse the text cleaner, so the code after them is read correctly.

### Apps

- Web: Logic and Complexity filters, colours and icons; "How it works" describes the new checks.
- Mac: Logic and Complexity kinds; Logic sits under Bugs and Complexity under Speed. Version 3.4.0.

## 3.3

The review engine, model and evaluation were rebuilt around real code. The interface and every earlier feature stay.

### Model

- Retrained the argument-order model on real Java and Python code and 120 real swapped-argument bug fixes (ManySStuBs4J, PySStuBs, CC BY 4.0), with a project-level split and deduplication. Five models were compared on the same data; a 16-unit MLP was chosen on validation.
- Cross-validated over all 120 real bugs, each scored by a model that never saw its project: 47 caught (39%) at about 1 false alarm per 1,000 correct calls. v0.2 caught 30 (25%) at 0.03%. At that stricter budget the two are about equal. Full results in `ml/MODEL_CARD.md`.
- Now reads Java and calls with up to six arguments (v0.2: JS/TS/Python, two arguments).
- Findings show an empirical false-alarm count from held-out projects instead of a raw score.

### Detection

- **Confirmed syntax errors.** Python: a checker that matches CPython on 2,296 of 2,297 injected errors with no false positives on 2,581 real files. Plain JavaScript: the acorn parser, loaded only when needed.
- **Confirmed argument-count errors** for Python functions (20 of 20 agree with `ast` on real code), likely for methods.
- **New checks:** misspelled names, assignment in a condition, self and NaN comparison, `is` with a literal, off-by-one loops, `indexOf > 0`, `map(parseInt)`, shared rows, `forEach(async)`, lost return values, unreachable code, unguarded division by length, unchecked regex matches, linear searches and front-of-list operations in loops, sequential awaits, eval and code built from text, HTML built from variables, SQL built by formatting, shell commands, unsafe YAML and pickle, disabled TLS checks, weak hashes, hard-coded secrets, predictable random tokens, JUnit expected/actual order, and more.
- Each finding has a certainty (confirmed, likely, possible), a severity, a reason, why it matters and a suggested change; results are ranked by them.
- Feature ideas about list filters now appear only in UI files.

### Speed

- Incremental review: the web worker and the Mac app keep one engine and a per-file cache, so after an edit only the changed file is analysed (0.9 ms against 23 ms for a full review of 10,500 lines).
- Benchmarks for cold start, warm and incremental review, inference, memory and size in `ml/BENCHMARKS.md`.

### Apps

- Web: Error and Security kinds, a Confirmed only filter, certainty badges, why-it-matters text, model evidence, dismissals that persist in the browser, unchanged-file count in the status line.
- Mac: runs the shared engine for JS, TS, Python and Java in one cached JavaScriptCore context; shows certainty and why it matters; errors and security notes sit under Bugs. Swift rules still cover the other languages.

### Engineering

- Reproducible pipeline in `ml/pipeline/` with pinned requirements, dataset checksums and fixed seeds.
- Tests for every rule family with negative cases, syntax checks, Python/JS feature parity, incremental caching and hostile input; Swift tests for the shared engine.
- New docs: `docs/ARCHITECTURE.md`, `ml/MODEL_CARD.md`, `ml/DATASETS.md`, `ml/BENCHMARKS.md`.
- Removed the v0.2 synthetic training script and data; their weights remain in `train_models.py` as baseline A.

### Known limits

- The model reads names only and misses about 3 in 5 real swaps. One-letter names are rarely flagged.
- TypeScript and JSX are not parsed for syntax errors.
- The misspelled-name check is right about 2 times in 3 on real Python.
- No real JavaScript or TypeScript bugs were available for evaluation.

## 0.2

Browser edition with a shared argument-order classifier, folder watching and a floating window; Mac app shares the classifier.

## 0.1

Floating macOS reviewer with local checks and optional Ollama feedback.
