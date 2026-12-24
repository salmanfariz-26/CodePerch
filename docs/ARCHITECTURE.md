# Architecture

CodePerch has one review engine, written in dependency-free JavaScript, and two shells around it: a static web app and a native macOS panel. All analysis runs on the device.

```
              docs/engine.js   parsers, rules, ranking, per-file cache
              docs/pairs.js    argument-order features and inference
              docs/model.js    trained weights (data only)
              docs/structure.js  block structure: logic and complexity
              docs/project.js    imports, exports and calls across files
              docs/semantic.js   scopes, reachability and values on a syntax tree
              docs/vendor/babel-parser.js  JavaScript, TypeScript and JSX parser, loaded on demand
              docs/vendor/acorn.js  fallback JavaScript parser, loaded only if Babel fails to load
                     |
     +---------------+-------------------+------------------+
     |                                   |                  |
 Web Worker (docs/reviewer.js)    JavaScriptCore         Node
 browser edition, any OS          Mac app                tests, benchmarks,
 and phone                        (SharedEngine)         ml/pipeline
```

## The engine (`docs/engine.js`)

`PerchEngine.session()` returns an object with `review(sources)`. For each `{path, text}` it hashes the text (FNV-1a plus length). Unchanged files reuse their cached findings; changed files are analysed again. It returns `{notes, limited, analyzed, reused, project}`. Repeated blocks across files are computed over the cached block hashes on every call.

Per file, in order:

1. **Clean.** Strings are masked to `Q` plus spaces and comments to spaces, keeping every column, so patterns never match inside text and reported columns stay right.
2. **Syntax (confirmed).** Python: a checker for brackets, strings, block colons and indentation that reports the first error, as CPython does. Plain JavaScript (`.js`, `.mjs`, `.cjs`): @babel/parser, as a module and then as a script when the only complaints are module rules (such as `with`); the same parse is reused by step 7. acorn is used only by a host that loads it instead (the Mac app doesn't bundle it). TypeScript, TSX and JSX: @babel/parser with error recovery, reporting the first error that is a real syntax error (some recoverable codes, such as type-only rules, are skipped).
3. **Names and calls.** `PerchProject.pythonCalls` reads Python scopes (module, class, def; lambdas and comprehensions hide their own names) and records every binding of every name. A call is checked only when its name resolves, by Python's rules, to exactly one undecorated definition; `PerchProject.bindCall` then binds the arguments as CPython does and reports the first TypeError. Functions are confirmed; constructors and `self.` methods are likely. A use that is one edit away from a defined name, and never defined itself, is a possible misspelling (Python and JS/TS; skipped with `import *`, `eval` or `with`).
4. **Argument order (ML).** `PerchPairs.inspect` finds definitions and calls in the same file (Java: methods keyed by name and arity), scores up to 6 argument pairs per call and reports the best pair above the threshold.
5. **Line rules.** 57 patterns for logic errors, missing edge cases, security, performance, cleanup and feature ideas. Each states its kind, severity, certainty, reason, why it matters, a suggested action and, where safe, a corrected line.
6. **Structure (`docs/structure.js`).** For Python, JS/TS and Java the cleaned lines are turned into blocks: indentation with bracket continuation for Python, matched braces elsewhere. From those come functions and loops. Each function gets a branch count (1 + if, elif, for, while, except, case, catch, `and`/`or`/`&&`/`||`/`??`/`?:`, nested functions excluded), nesting depth and length. Loops give nested lookups with a growth estimate, triple nesting, reused loop variables and collections changed while looped over. Line patterns add always-true and always-false conditions, repeated if/elif conditions, switch fall-through, self-assignment, discarded results, float equality and exits inside `finally`. The engine calls `PerchStructure.analyze` only after the syntax check passes.
7. **Semantics (`docs/semantic.js`).** For JS/TS files that parsed, under 400 KB: `analyzeTree` walks the Babel tree once to build scopes, a declaration for every binding and a list of references for each. `completes` says whether a statement can finish normally (return, throw, break and continue leave; if/else, switch with default and try/catch/finally combine their parts; loops with a constant true test leave only through break). From these come unreachable code, missing returns (TypeScript only), constant comparisons, dead stores, Promises used as values and results of functions that return nothing. A data-flow pass then runs each function as an abstract interpreter over local variables: each holds a value kind (Promise, null or undefined, a known number, string or boolean, an object, or unknown); branches join, conditions narrow (`x !== null`, `x === 'a'`), loops repeat until nothing changes, and `try`, `switch`, labels and closures are followed. From it come Promises kept in variables, variables used before assignment, null reads, comparisons that fold to a constant and division by a zero variable. Index and arithmetic slips (`a[a.length]`, reverse loops from `length`, one-argument `Math.max`, reversed clamps, `lo + hi / 2`) are read from the tree in the same walk as the constant checks. The facts about exported functions are attached to the file's summary (step 8) for `PerchProject.link`. Python gets the unreachable-code check from logical lines and indentation. The engine skips this step when the parser isn't loaded.
8. **Summary for linking (`docs/project.js`).** If the file parsed, `PerchProject.summarize` records what it defines and exports (with signatures), what it imports and binds, and its calls through imported names, and stores that in the cache with the findings. A Python call is kept only where the scope index (`pyScopes`, shared with step 3) shows the name still means that import; in JS/TS, parameters and block declarations with the same name hide it. The argument binder and the model only see calls kept this way.
9. **Limits and ranking.** At most 5 notes per rule and 40 per file. Notes are ranked by severity, then certainty, then model evidence.
10. **Identity.** After ranking, each note gets `id` (unique in the review; selection and navigation) and `fingerprint` (file, rule, enclosing function, normalized code and occurrence number; dismissal). Split lines are cached per file version for this step.
11. **Feedback ranking (`docs/feedback.js`, in the page and the Mac app).** Not part of the engine: the page (or `Feedback.swift` through JavaScriptCore) reorders the engine's notes for this user. Each rule has a Beta posterior over "useful to me" from a neutral prior; votes also count half for other rules of the same kind; each vote fades from its own date with a 120-day half-life. The stored votes are the only record: weights are recomputed from them, so undo is exact. Pinned notes (confirmed, syntax errors, high severity) keep their exact slots; the other slots are refilled by posterior mean, ties in engine order. `explain` compares positions in the engine's and the final order of the shown notes. Rules hidden for a workspace are filtered out unless pinned; workspace ids are random per folder handle (web, IndexedDB) or a salted SHA-256 of volume and file identifier (Mac), and `session:` ids are never saved. The state holds rule and kind names, verdicts, timestamps and fingerprint hashes only.

After the per-file pass, `PerchProject.link` runs over every cached summary, so it costs nothing extra to re-read unchanged files:

- **Resolve.** Python: relative imports exactly; absolute ones by dotted-path suffix, preferring the importer's own tree, never into a package nested inside another, never for a standard-library name. JS/TS: relative specifiers with extensions, `.js` to `.ts` and index files, and path aliases from the nearest `tsconfig.json` or `jsconfig.json` above the importing file (`compilerOptions.paths`, longest prefix first, then `baseUrl`; an `extends` chain is not followed). The config files are read by the engine, never reviewed as code. Star re-exports, `export {a as b} from`, re-exported imports and default exports are followed for the facts about each exported function. Java: package plus class name.
- **Check.** Semantic facts: an imported async function used as a condition or for a property, and an imported function that returns nothing used as a value. Imported names against the target's names (open modules skipped; package `__init__` targets only for near-miss typos, since compiled submodules are invisible). Python calls against the definition's parameters. The argument-order model through `PerchPairs.judge`. Module-level import edges through Tarjan's algorithm for cycles.
- **Report.** Cross-file notes carry `related: [{path, line, label}]`, the location of the definition, module or next import. At most 5 per rule per file. `project` in the result counts files, imports, imports resolved and calls checked.

Kinds: Error, Security, Logic, Bug risk, Performance, Complexity, Cleanup and Feature (ideas).

Every note carries `certainty`: **confirmed** (the language rejects it, or an exact check proves it), **likely** (a known mistake pattern), **possible** (needs context the review cannot see; all ML findings).

## Web edition (`docs/`)

- `index.html`: strict Content Security Policy (`connect-src 'none'`, no inline script), so the page cannot send code anywhere.
- `app.js`: UI state, folder and file reading through `scope.js`, rendering, filters, keyboard navigation. Dismissed findings are stored in `localStorage` as hashes of path, title and line text, never the code.
- `reviewer.js`: a Web Worker that stays alive between reviews and keeps one engine session, so watching a folder re-analyses only saved files. It loads @babel/parser the first time a JavaScript or TypeScript file arrives, and acorn only if that fails.
- Served as static files by GitHub Pages. Works in current Chrome, Edge, Safari and Firefox on desktop and mobile; folder watching and the floating window need Chromium APIs and fall back to snapshots elsewhere.

## Mac edition (`Sources/`)

- `PerchCore/Review.swift`: folder scanning, exclusions and limits. JS, TS, Python and Java files go to the shared engine; Swift, Kotlin, Go, Rust, C, C++, C# and Ruby use the Swift rules in the same file. No file is checked by both.
- `PerchCore/ArgumentModel.swift` (`SharedEngine`): one `JSContext`, created on first use and kept, evaluating only the bundled scripts. User source is passed as data. A lock serialises calls.
- `PerchCore/Intelligence.swift`: optional Ollama review on `127.0.0.1`, unchanged in 3.3.
- `CodePerch/`: the floating panel, menu bar item and session state. Errors and security notes appear under the Bugs filter with their own colour and icon; the card shows certainty and why the note matters.

## Training pipeline (`ml/`)

Offline Python scripts build the dataset, train and compare models, and export `docs/model.js`. The app never runs Python. `ml/pipeline/names.py` and `docs/pairs.js` implement the same features; tests in both languages compare them on 200 shared vectors. See [ml/README.md](../ml/README.md).

## Tests

| Command | Covers |
| --- | --- |
| `node tests-web/checks.mjs` | Engine, model parity, cross-file links (positive and negative cases, incremental re-link), syntax (including TypeScript, TSX and JSX), semantics on the syntax tree and across files, every rule family with positive and negative cases, ranking, incremental cache, hostile input, folder scope |
| `node ml/evaluate.mjs --check` | The 30 hand-written swapped-argument pairs: fails on any false alarm or fewer than 19 caught |
| `ml/.venv/bin/python -m pytest -q ml/tests` | Python features and parity with JavaScript, Python call binding, the 3.8 type extraction |
| `ml/.venv/bin/python ml/pipeline/audit_data.py` | Local only (reads the git-ignored corpus): label conflicts, duplicates and leakage across splits, as counts in `ml/results/data_audit.json` |
| `ml/.venv/bin/python ml/pipeline/eval_v381.py` | Local only: the model on cleaned data, thresholds from validation projects only, pair-level and whole-call results (`ml/results/metrics_v381.json`) |
| `swift run PerchChecks` | Swift scanner, exclusions, shared engine in JavaScriptCore (including the parser and semantic checks), Ollama citation checks |
| `swift run CodePerch --check-ui` | Panel: watching, pause, compact alert, dismissal, demo, navigation, filters |
| `python3 tests-web/browser.py` | Needs Python Playwright: the web app end to end, including the worker, dismissals per workspace, and a review with the syntax-tree parser blocked |

GitHub Actions (`.github/workflows/ci.yml`) runs all of these on every pull request and on pushes to main: the Node checks and regression set, the Python tests (model parity first), the browser test in Chromium, and the Swift build, checks and interface checks on macOS. It needs no secrets and downloads no datasets; the evaluations that read third-party corpora (`ml/pipeline/eval_*.mjs`) stay local.

## Failure behaviour (3.8.1)

- **Parser missing.** The worker loads `@babel/parser` first and acorn only if that fails. Whether the tree parser loaded is returned with every review (`tree`); without it, line rules and the model still run, syntax errors and checks on the syntax tree are skipped, and the page says so. The Mac app bundles the parser, so it is never fetched.
- **Built-ins.** Checks on the syntax tree treat `Math`, `Promise`, `fetch` and `undefined` as built-ins only when scope resolution finds no declaration for the name. Line rules that depend on a built-in (`NaN`, `parseInt`, `Array`, and Python's `sorted`, `range`, `len`) skip a file that declares or imports that name.
- **Stored feedback.** `PerchFeedback.load` keeps only well-formed votes and hidden-rule lists, so a damaged value in storage drops those entries instead of breaking every review.
