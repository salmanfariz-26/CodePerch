# Changelog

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
