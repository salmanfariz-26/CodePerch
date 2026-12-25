# Changelog

## 3.8.2

**Renamed from CodePerch to Snag.** The site moves to https://salmanfariz-26.github.io/Snag/ and the Mac app to Snag.app. Saved feedback in the browser is kept; the Mac app's saved preferences start fresh because its bundle identifier changed.

**New mark.** A 4 by 4 grid with one cell turned out of place replaces the bird in the site header, the browser tab icon, the Mac panel and the menu bar (drawn in one colour there, with the odd cell as an outline). The site's accent colour moves from orange to the mark's green.

Three detection fixes. Each has a regression test that fails on 3.8.1.

- **Constant HTML before a closing brace.** `if (el) { el.innerHTML = "<b>x</b>"; }` was reported as "HTML built from a variable" because the line didn't end right after the string. A fixed string followed only by `;`, `}` or `)` is now treated as constant; a variable or a built string is still reported.
- **"Not equal" conditions need two literals.** `x != a or x != b` is false when `a`, `b` and `x` are equal, so it is now reported only for two different literal values (`x != "a" or x != "b"`, `x !== 1 || x !== 2`), as the matching "always false" rule already did. On real code this removes a false alarm on `null != r[Symbol.iterator] || null != r["@@iterator"]`. Names that start with Q are no longer mistaken for masked strings.
- **typeof is not the value.** `typeof x === 'number' && x === 0` was reported as always false, with a suggestion that changed its meaning. The first operand after `typeof` is now skipped. On real code this removes 2 false alarms.
- **Suggestions for these conditions are built correctly.** The fix for `x != "a" or x != "b"` was built at the wrong place (the spaces inside a masked string were read as the spaces around `or`) and was then rejected by the syntax check, so no suggestion appeared. It now suggests `x != "a" and x != "b"`. When another `and`/`or`/`&&`/`||` shares the line, the finding has no suggestion, because swapping one connective would change precedence.

On 4,263 real files the only change is the 3 false alarms removed; every suggestion still passes the suggestion audit (831 shown, 0 problems).

## 3.8.1 (stabilization)

- **NaN comparisons use the syntax tree.** `return x + y === NaN` suggested `return x + Number.isNaN(y)`, because the operand was found with a pattern. The check now runs on the syntax tree and wraps the whole other operand: `return Number.isNaN(x + y)`, also for reversed comparisons, `!=`/`!==`, negation, calls and nested expressions, and only when `NaN` is the global. Without a tree (parser not loaded) the finding is still shown, with no suggestion. Tests run each corrected fixture on inputs that are and aren't NaN.
- **Forward loops follow the control flow.** `for (let i = 0; i <= a.length; ++i) { sum += a[i]; if (i === a.length) break; }` was missed: a comparison anywhere in the next lines was taken as a guard. The check now runs on the syntax tree with the same analysis as reverse loops: it is reported only when the body reads `a[i]` with nothing before the read that rules out `i === a.length`. A loop that never reads `a[i]` is not reported. Without a tree, the line fallback now only counts a comparison that comes before the first read.
- **Names that start with Q.** Strings are masked as `Q` for detection, so `value is Q` (a sentinel object) was reported as an identity check against a string, and `x is QuerySet` on real code too. A `Q` now counts as a string only where the original line has a quote at that column. The same check now applies to the always-true/always-false condition rules, `innerHTML = Q` (now reported as a variable) and `require(Q)`.
- **Suggested corrections are built from the original line.** Detection still reads a masked copy of each line (strings and comments blanked), but every correction is now applied at the same columns of the original line, so string literals, comments, spacing and indentation come through unchanged. Before this, suggestions could show the masking placeholders (`[Q   ,Q   ].map(Number)`), lose spaces (`xis None`) or keep a blanked string (`value == Q      :`). Every whole-line suggestion is shown only if it changes the line and the file still parses with it (Python's checker, or @babel/parser for JavaScript and TypeScript); anything else shows no suggestion. `.map(parseInt)` now suggests `.map(s => parseInt(s, 10))`, which keeps parseInt's behaviour. `yaml.load(..., Loader=...)` no longer suggests `safe_load` with an argument it doesn't take. On 4,263 real files, all 832 suggestions shown kept every string and comment and the line's indentation.
- **Reverse-loop fixes read every item.** The suggestion rewrites the whole loop header: `for (let i = a.length; i > 0; --i)` becomes `for (let i = a.length - 1; i >= 0; --i)`. Changing only the start would have skipped `a[0]`. The tests run each suggested loop on `[]`, `[10]` and `[10, 20, 30]` and compare with the expected sum. `i !== 0` loops are now reported; a guard `if (i > a.length) continue` no longer counts as protection (it is false at `a.length`); a forward loop guarded on its own line (`for (...; i <= a.length; ...) if (i < a.length) ...`) is not reported.
- **Built-ins follow scope.** `function convert(parseInt, values) { return values.map(parseInt) }` is no longer reported, while `.map(parseInt)` elsewhere in the same file still is. JavaScript rules about `NaN`, `parseInt`, `Array` and `JSON` use scope resolution on the syntax tree (falling back to the whole file when no tree is available). Python's `sorted`, `range` and `len` count as shadowed only inside the function that binds them. `Array.find(...) > 0` is no longer reported: `find` returns the element; `findIndex`, `lastIndexOf`, `search` and Python's `str.find` and `str.index` are.
- **Masking fixes.** Escaped backticks and templates nested inside `${...}` no longer end a template literal early, and a `#!` line is not read as code. On real files this removes 10 false "Name may be misspelled" findings.
- **Long Python statements are fast again.** A statement holding many calls (a large table of calls, for example) was analysed in quadratic time: one 4,612-line real file took 5.8 s and a synthetic 4,000-call table 9.6 s. They now take 65 ms and 94 ms. On 400 real Python files the full review went from 17.8 s to 4.6 s, with identical findings (checked on 2,434 files).
- **Model evidence wording.** The false-alarm figures are measured on argument pairs, not whole calls. The finding's evidence line, README and model card now say so, with the whole-call rate (about 1 in 400 correct calls) beside it.
- **Reverse loops read the control flow.** "Loop starts one past the end" now looks at the loop's real start, condition and update, and at what lies between the body start and the read of `a[i]`. It is no longer reported when an `if (i === a.length) continue`, `break`, `return`, an enclosing `if (i < a.length)`, `&&`, `?:` or a change to `i` comes first. It is now reported for `i > 0`, `i >= 1`, `0 <= i`, `i > -1` and a bare `i`, and for `--i`, `i -= 1` and `i = i - 1`. Until now `for (let i = a.length; i > 0; --i) sum += a[i]` was missed.
- **Built-ins are checked for shadowing.** `const Math = {max: ...}; Math.max("hello")` is no longer treated as the real `Math`. Checks on the syntax tree use scope resolution (`Promise`, `fetch` and `undefined` already did; `Math` didn't). Line rules about `NaN`, `parseInt`, `Array`, and Python's `sorted`, `range` and `len` step aside when the file defines or imports that name.
- **Found in an audit of tricky inputs** (36 cases over nested scopes, async code, imports, control flow and arithmetic): a Promise compared with `null` or `undefined` (always false) is reported; `Math.floor(lo + hi / 2)` and `(lo + hi / 2) | 0` are reported like `lo + hi / 2`; an async arrow kept in a class field (`load = async () => ...`) counts as async in `this.load()`, unless the class assigns `this.load` again.
- **A parser that fails to load is reported.** If the syntax-tree parser can't be downloaded, the review still runs, and a notice says that syntax errors and code-flow checks were skipped for JavaScript and TypeScript files. Until now this was silent.
- **Stored feedback is validated entry by entry.** A malformed value in browser storage (or the Mac app's preferences), such as a list of hidden rules that isn't a list, made every review throw. Bad entries are now dropped and the rest kept.
- **Model data audited, model kept.** The 142 suspect calls from 3.8 are the buggy line in an older copy of the same file; with them, contradictory labels and forks split across training and evaluation removed, and thresholds chosen on separate validation projects only, the shipped architecture catches about 55 of 116 real bugs with 0.11% of correct argument pairs flagged (0.26% of correct whole calls), and the 3.8 type-aware model about 55 at 0.10% of pairs. No candidate is reliably better, so the model is unchanged. Pair-level and whole-call results are reported separately in ml/MODEL_CARD.md.
- **Loop header lines are checked.** A line that opens a loop (`for ... {` in JavaScript, `for ...:` in Python) used to skip every line rule, which hid `for (let i = 0; i <= a.length; i++) {`, `for i in range(len(x) + 1):` and `for k in d.keys():`. On 4,263 real files this adds 68 `.keys()` cleanups, 7 `range(len(x) + 1)` findings and 2 `eval()` calls inside a `for` header's sort key. "Loop runs one step too far" now skips loops whose body compares the index with the length first, as path parsers do.

## Continuous integration

- GitHub Actions runs the engine checks, the swapped-argument regression set (`ml/evaluate.mjs --check`, new), the Python tests with model parity, the browser test in Chromium, and the Swift build and checks on macOS, on every pull request and push to main.

## 3.8 (model investigation; the shipped model is unchanged)

- Tried to raise the swapped-argument model's recall on 120 real swaps at the same false-alarm rate: learned token affinities with argument-shape tokens, declared-type features, and training without swaps that wouldn't compile. None beat the 3.3 model in grouped cross-validation at matched false-alarm rates (3 seeds), so it stays. Details and numbers are in ml/MODEL_CARD.md, "3.8 investigation".
- The dataset build now records a call id and declared types per row, and adds evaluation-only rows for whole-call metrics. The training rows are unchanged.
- Found 142 calls labelled correct that are identical to a real buggy call. Leaving those out of training and of the false-alarm count, the 3.3 architecture catches about 56 of 120 real swaps at a matched 0.1% false-alarm rate, against about 46 with them counted as correct (mean of 3 seeds).

## 3.7.1

- **One parser for JavaScript.** Plain JavaScript was parsed twice, by acorn for the syntax check and by @babel/parser for the semantic checks. On 11,700 real files (1.68M lines) and 2,000 injected syntax errors, Babel found every error acorn found and reported no file acorn accepted, once a module-only complaint (`with` in an old test file) falls back to script mode. Babel now does both jobs from one parse. The browser loads acorn only if Babel fails to load, and the Mac app no longer bundles it (249 KB). Four old test files that `return` at the top level are accepted now, as Node accepts them in CommonJS.
- **TypeScript path aliases.** Imports such as `@/lib/auth` resolve through `compilerOptions.paths` and `baseUrl` in the nearest `tsconfig.json` or `jsconfig.json`, so cross-file checks (missing exports, argument counts, Promises) follow them. Opening a folder now picks up those two files, in the browser and the Mac app. They are never reviewed as code. An `extends` chain isn't followed.
- **Boundaries and arithmetic.** Reading `a[a.length]`, a reverse loop that starts at `a.length` and reads `a[i]`, `Math.max(x)` or `Math.min(x)` with one value, a clamp whose fixed bounds are reversed (always the same result), `mid = lo + hi / 2`, and division or `%` by a variable that is 0 on that path. A zero known only from `x === 0` is skipped, since `1 / x` is the usual test for -0.

### How it was measured

See BENCHMARKS.md, "3.7.1". The parser comparison is `ml/pipeline/eval_js_parsers.mjs`.

## 3.7

Checks that read a real syntax tree, in the browser and the Mac app.

### Syntax

- TypeScript, TSX and JSX files now get a syntax check through @babel/parser 7.29.8 (MIT), as plain JavaScript already did through acorn. The finding names the parser, and TypeScript errors say the file won't build.
- JSX inside a `.js` file, common in React projects, is no longer reported as a syntax error.

### Semantics (`docs/semantic.js`)

The parser's tree gives scopes, every reference to every declaration and which statements can be reached. From that:

- **Unreachable code**: a statement after return, throw, break or continue, or after an if/else, switch or try whose every path leaves. Python too, by block indentation (a lone `pass` after the exit is ignored).
- **Missing return** (TypeScript): a function that returns a value on some paths and falls off the end on others. Shapes that are usually meant are left alone: a search loop as the last statement, a last call such as `assertNever(x)`, a switch without default whose cases all return (exhaustive over a union), early `return f()` exits in callbacks, and functions whose declared type allows undefined. Plain JavaScript returns undefined on purpose too often, so it isn't checked there.
- **Constant comparison**: a `const` that holds a literal, compared with a different literal (`mode === 'light'` when `mode` is `'dark'`), including a switch case that can never match.
- **Promise misuse**: an async function's result used as a condition or for a property without `await`, for local functions, `this.method()` calls in the same class, and imported functions in another file.
- **Result of a function that returns nothing**: assigning or testing the result of a function with no value return (not generators, and not methods, which a subclass may override). Across files too.
- **Dead store**: a variable set and then set again before anything reads it (a `void 0` or other placeholder start value is fine).

Facts about each file's exported functions (async, returns a value, always throws) go into its project summary, so checks across files work from the other file's tree without parsing it again.

### Speed

- The browser loads the TypeScript/JSX parser (513 KB) only when a JavaScript or TypeScript file arrives; Python-only reviews never fetch it.
- A function-header pattern in `structure.js` backtracked for hundreds of milliseconds on long lines with masked strings. It is now tested only on lines that can match; findings are identical on 911 real files and the whole review of the repository's own JavaScript went from about 310 ms to 105 ms. See [ml/BENCHMARKS.md](ml/BENCHMARKS.md#semantics-on-the-syntax-tree-37).

### Review fixes

- **Every export name counts.** A function exported under several names (`export function ready` and `export default ready`, `export {f as g}`) kept only the last name, so imports of the others weren't checked. Facts now follow aliases, default exports, `export {a as b} from`, re-exported imports and `export * from` (never for default).
- **Promises kept in variables.** A data-flow pass now follows each local variable through assignments, branches, loops, `try` and closures. `const result = check(); if (result)` is reported, through aliases and for imported functions too. Awaited, overwritten or ambiguous values (`c ? check() : null`) are not. A declared `Promise<T>` return type counts without `async`; `.catch()` and `.finally()` count only on a known Promise, since schema libraries have their own `catch`.
- **Dismissals belong to their workspace.** In the browser, hiding one finding is stored with the workspace id, so another project or another paste with the same code still shows it. Dismissals of pasted code and selected files are never saved. Older dismissals had no workspace and are not carried over. Rule rankings from feedback stay global, as before. The Mac app already kept dismissals per folder in memory.
- **Values along each path** (from the same pass): a variable used before anything assigns it, a property read from a value that is null or undefined on every path (also inside `if (x === null)`), and comparisons that fold to a constant (`60 * 60 === 3601`, or `mode === 'b'` inside `if (mode === 'a')`). Restating an earlier check (`else if (x === 37)` after `if (x !== 37)`) and comparing two named constants are left alone. A check for results that are null only sometimes was tried and left out: most such reads in real code were guarded in ways the analysis doesn't follow.
- The new comparison check found a leftover variable in Snag's own `project.js` (`let d = 0` tested with `d < 0`), now removed.

### How it was measured

`ml/pipeline/eval_semantic.mjs` compares the new checks with the TypeScript 5.9 compiler (used only as a reference, never shipped) on 466 real TypeScript files from 16 packages, and injects mistakes that the compiler confirms. `ml/pipeline/eval_semantic_py.py` compares the Python check with Python's own `ast` on 2,581 real files. On clean code, none of the checks the references can judge reported anything they didn't (the compiler has no dead-store check, so that one was measured on injected mistakes and by reading findings on 1.3 million lines of real JavaScript). Recall on injected mistakes is 82% to 100% per check. Details and the open gaps are in the benchmarks.

## 3.6

Local feedback learning, in the browser and the Mac app.

### Feedback on findings

- Each finding can be marked **Helpful**, **Not correct** or **Intended**, hidden once, or hidden as a rule for one project. Pressing a verdict again takes it back, and a new verdict replaces the old one.
- Findings from a rule you marked move up or down for you. A little of it carries to other rules of the same kind. Every moved finding says why, with a link to your feedback.
- Confirmed findings, syntax errors and high-severity findings are pinned: they stay in the slot the engine gave them, can't be hidden by rule, and their votes don't change any ranking. Feedback fades with a half-life of 120 days, so nothing is pushed down for good.
- With no feedback the order is exactly the engine's order.
- Explanations come from positions: a finding says "higher" only if it moved up and "lower" only if it moved down, compared with the engine's order of exactly the findings on screen (after filters and hidden rules). A finding that moved only because others moved says so; one that stayed put says nothing.
- Votes are the only stored record of feedback; rule and kind weights are recomputed from them, each vote faded from its own date. Changing or undoing a vote removes exactly what it contributed, however long ago it was given.
- "Your feedback" (web: under •••; Mac: in the help panel and ••• menu) explains the effect, lists your verdicts per rule and the rules hidden in this project, and resets everything in two steps.

### Privacy

- Feedback is kept only in the browser's local storage or the Mac's preferences, as rule and kind names, verdicts, timestamps and fingerprint hashes. No code, file names, paths or messages are stored.
- Hidden rules belong to a workspace identity, not a folder name, so two folders called `src` never share them. In the browser, a folder opened with Open folder gets a random id kept with its folder handle (matched again with `isSameEntry`); on the Mac, a folder's id is a salted SHA-256 of its volume and file identifier, so it survives renames. Pasted code, selected files and folders read through the file input have no lasting identity: rules hidden there last until the page is closed and are never saved, and the app says so. Nothing is sent anywhere, and no account is needed. A test checks the stored state for code and paths.
- One file, `docs/feedback.js`, ranks for both apps; the Mac app runs it in JavaScriptCore.

### How the method was chosen

`ml/pipeline/eval_feedback.mjs` compares six ways of ranking on the engine's real findings for 440 projects from the corpus, with 300 simulated users whose tastes are drawn independently of a finding's certainty or severity. Simulated users are not real people; the numbers show how fast each method adapts to a known taste, not how much real users will gain. NDCG@8 over reviews 2 to 15:

| Method | NDCG@8 | Pinned findings pushed out of the top 8 |
| --- | --- | --- |
| Engine order (baseline) | 0.805 | 0 |
| Vote ratio per rule | 0.858 | 0 |
| Beta posterior per rule | 0.858 | 0 |
| **Beta posterior, rule + kind (shipped)** | **0.861** | 0 |
| Thompson sampling, rule + kind | 0.854 | 0 |
| Online logistic regression | 0.856 | 0 |

The shipped method beats the baseline by 0.056 (95% interval ±0.006; 272 of 300 users better, 28 worse) and each alternative by 0.004 to 0.008, small but outside the paired 95% intervals. Thompson sampling explores at random, so a user would see the order change without giving feedback; it also scored lowest of the learners. Ranking 400 findings takes 0.58 ms (p50) at the 3,000-vote cap, because weights are recomputed from the votes.

An earlier version of the comparison drew the simulated tastes from the same certainty and severity prior the learners started from, and let pinned findings jump to the top; together that gave every learner a fake head start (0.947 against 0.821 on the first review, before any feedback). Both were removed.

## 3.5.1

Fixes for four reported bugs. Each has a regression test that failed before the fix.

### Python calls follow Python's scope rules

- A call is checked only when the name provably refers to one definition. Parameters, local variables, loop, `with` and `except` targets, imports, lambdas, comprehensions, `global` and `nonlocal`, and names assigned or defined twice all hide or replace a function, as they do in Python. Class bodies are not visible from methods. `def invoke(send): return send(2)` no longer reports a missing argument for an unrelated module-level `send`.
- Nested functions and closures are now checked, and so are `self.method(...)` calls inside the same class (rated *likely*, since a subclass may override the method), plus `@staticmethod` and `@classmethod`. Methods whose body is only `pass`, `...` or a `raise` are placeholders and are skipped. Calls inside `pytest.raises(TypeError)` blocks, decorated functions and modules that use `exec`, `globals()` or star imports are left alone.
- Class constructors are checked against `__init__`, including inherited ones from classes in the same file (rated *likely*).

### Calls into other files follow the same scope rules

- A call through an imported name is checked only where that name still means the import. `from helper import send` followed by `def invoke(send): return send(2)` no longer reports a missing argument; the same holds for `import helper as h` with a parameter called `h`, aliases (`import send as deliver`), local assignments, comprehension and lambda variables, and `global` rebinding. A wrong call to the import outside that scope is still found. The swapped-argument model runs only on calls resolved this way.
- JavaScript and TypeScript get the same rule for the model: parameters of functions, methods and arrows, `catch` variables and block declarations (destructuring included) hide an imported name.
- Only writes can now make a module "dynamic": `exec` without its own namespace, assignments into `globals()`, `vars()` or `locals()`, `globals().update`, `setattr` on a module, star imports. Reading `globals()` or `sys.modules` no longer hides every module-level name.

### Python argument binding

- Arguments are bound the way CPython binds them: positional, keyword, defaults, keyword-only, positional-only, `*args` and `**kwargs`. New findings: a missing parameter in a keyword call (`send(a=3)`), an unknown keyword, an argument given twice, a positional-only parameter passed by name, a keyword repeated. Calls that use `*x` or `**x` report only what is wrong for every possible expansion.
- Multi-line calls, triple-quoted string arguments and backslash continuations are read correctly. The same binder now checks calls into other files.

### Finding identity

- Every finding has a unique `id` for selection and a separate `fingerprint` for dismissal, built from the file, rule, enclosing function, the code on the line and which occurrence of that code it is. The same code twice in a file now gives two findings that open and dismiss separately, and a dismissal survives edits elsewhere in the file. Web dismissals saved before 3.5.1 are not carried over, because their keys could match more than one finding.
- The Mac app uses the same fingerprints for dismissal and for spotting new findings, so a finding that only moved lines is not announced as new.

### Measured

- On 2.73 million lines of real Python (5,721 files), every in-file argument finding was checked by an independent oracle built on Python's `ast` and `inspect.Signature.bind`: 33 findings, all real TypeErrors. 3.5 reported 95 on the same code, of which 11 were false and 68 could not be tied to one definition.
- Recall on 1,200 bugs injected into real calls, each confirmed by the oracle: 98 to 99% per kind (3.5: 0 to 72%).
- Calls into other files: recall on injected extra arguments stays at 347 of 361 (96.1%), and no argument finding is raised on the unchanged projects.
- Review speed is unchanged (39 ms for 10,500 lines); re-review after one edit 1.4 to 1.9 ms (1.1 ms in 3.5). `session.clear()` now empties both of the session's caches.

### Also fixed

- A tuple target such as `(a)[0] = 1` no longer sends the scope reader into endless recursion.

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
- Cross-validated over all 120 real bugs, each scored by a model that never saw its project: 47 caught (39%) at about 1 false alarm per 1,000 argument pairs from correct calls. v0.2 caught 30 (25%) at 0.03%. At that stricter budget the two are about equal. Full results in `ml/MODEL_CARD.md`.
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
