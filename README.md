# <img src="docs/mark.svg" alt="" width="36" height="36" align="top"> Snag

[**Open Snag in your browser →**](https://salmanfariz-26.github.io/Snag/)

Review saved code or paste a snippet. See the exact line, why it matters and what to try next. A small trained model and local checks run on your device without an account, API key, GPU or Ollama installation.

Snag was called CodePerch until version 3.8.2. The old repository link redirects here; the old site link (`/CodePerch/`) no longer works. If you used the Mac app before, its preferences start fresh under the new name. Browser feedback and dismissed findings are kept.

## Browser edition

1. Try the checkout demo. The first finding flags a shipping label with the city and country reversed, found by the trained model. The second is a call in one file that swaps the arguments of a function defined in another, shown with that function's code. Open **Ideas** to see a feature suggestion.
2. Choose **Paste code**, **Open folder** or **••• → Select files**. Start with a small source folder. On phones, pasting a snippet is the easiest way to try it.
3. Use **Float** if available. On supported desktop browsers, the review stays above your editor. **Watching** checks for saved changes every five seconds while the tab is running. Click it to pause. Background tabs may be throttled. Other browsers review a snapshot. Re-select files after editing.
4. Navigate with the arrow keys, filter, copy a note, dismiss or restore findings. Choose **••• → Clear workspace** to remove the current review.

The app runs in modern browsers on desktop and mobile. Features are detected individually. The browser loads static assets from GitHub Pages, then reads source locally in memory. There is no project upload, tracking script or account system. Project text is displayed as text and never executed. Files are read-only. When you use **Copy note**, review details can enter your system clipboard.

**Coverage.** Python, JavaScript, TypeScript, JSX, TSX and Java get the full review: syntax errors (Python; JavaScript, TypeScript, JSX and TSX through @babel/parser), unreachable code, missing returns, comparisons that can never match, values overwritten before use, Promises used without `await` (also when kept in a variable), variables used before they are set, reads from null, reads past the end of an array, division by a zero variable, wrong argument counts, likely misspellings, logic errors (conditions that are always true or false, repeated branches, cases that fall through, lists changed while looped over), function complexity and nested-loop growth such as O(n × m), checks across files (imported names that don't exist, calls into another file with the wrong arguments, circular imports, also through tsconfig path aliases), missing edge cases, security risks, slow patterns, repeated code, feature ideas and a trained model for swapped arguments. Swift, Kotlin, C# and Rust have a few patterns. Each finding says how sure it is: **Confirmed** (the language rejects it), **Likely** (a known mistake pattern) or **Possible** (needs context the review cannot see). Dismissed findings stay hidden in that browser, for that project only. You can mark a finding Helpful, Not correct or Intended, or hide its rule for one project; findings from that rule then move up or down for you, explained on the finding. Confirmed and high-severity findings never move. Feedback stays on your device as rule names and counts, and can be reset. It cannot identify AI authorship. Open-ended Q&A is available separately in the Mac app with Ollama.

**Limits.** Folder scans consider up to 12,000 entries, 400 source files, 128 KB per file and 4 MB of source. Web imports skip some secret patterns, hidden paths, dependency directories and unusually long files or lines. Pasting bypasses file exclusions. A root `.perchignore` applies to folder selection when the browser exposes that file. Git ignore rules are not applied. Read the scope notice and choose folders carefully. If the JavaScript and TypeScript parser fails to load, the review still runs and says which checks were skipped.

## How Snag grew

Snag started on 23 December 2026 as a small Mac panel and grew one step at a time. Each version below has its own branch or commit, so you can open the code exactly as it was. The [changelog](CHANGELOG.md) has the full detail.

| Version | What it added | Code |
| --- | --- | --- |
| 0.1 | A floating Mac panel with local checks and optional feedback from a local model through Ollama. | [first commit](https://github.com/salmanfariz-26/Snag/commit/4bd6dab) |
| 0.2 | The browser edition, with the first argument-order classifier, folder watching and a floating window. The Mac app shares the classifier. | [commit](https://github.com/salmanfariz-26/Snag/commit/520b300) |
| 3.3 | The model retrained on real Java and Python code and 120 real swapped-argument bug fixes. Five models compared; a small neural network (16 hidden units) chosen. | [branch](https://github.com/salmanfariz-26/Snag/tree/v3.3) · [PR #1](https://github.com/salmanfariz-26/Snag/pull/1) |
| 3.4 | Logic and complexity checks: conditions that are always true or false, repeated branches, cases that fall through, function complexity. | [branch](https://github.com/salmanfariz-26/Snag/tree/complexity) · [PR #2](https://github.com/salmanfariz-26/Snag/pull/2) |
| 3.5 | Checks across files: imported names that don't exist, calls into another file with the wrong arguments, circular imports. | [branch](https://github.com/salmanfariz-26/Snag/tree/cross-file) · [PR #3](https://github.com/salmanfariz-26/Snag/pull/3) |
| 3.5.1 | Fixes for four reported bugs, including Python scope rules for calls. | [branch](https://github.com/salmanfariz-26/Snag/tree/v3.5.1) · [PR #5](https://github.com/salmanfariz-26/Snag/pull/5) |
| 3.6 | Local feedback learning: mark a finding Helpful, Not correct or Intended, and that rule moves up or down for you. | [branch](https://github.com/salmanfariz-26/Snag/tree/v3.6) · [PR #6](https://github.com/salmanfariz-26/Snag/pull/6) |
| 3.7 | Checks that read a real syntax tree, and TypeScript, TSX and JSX syntax checks. | [branch](https://github.com/salmanfariz-26/Snag/tree/v3.7) · [PR #7](https://github.com/salmanfariz-26/Snag/pull/7) |
| 3.7.1 | One JavaScript parser for everything, tsconfig path aliases, boundary checks. | [branch](https://github.com/salmanfariz-26/Snag/tree/v3.7.1) · [PR #8](https://github.com/salmanfariz-26/Snag/pull/8) |
| 3.8 | An attempt to improve the model. Nothing beat the 3.3 model at the same false-alarm rate, so it stayed. | [branch](https://github.com/salmanfariz-26/Snag/tree/v3.8) · [PR #9](https://github.com/salmanfariz-26/Snag/pull/9) |
| 3.8.1 | Stabilization, continuous integration, and a test of every suggested fix on 4,263 real files. | [branch](https://github.com/salmanfariz-26/Snag/tree/rc-3.8) · [PR #11](https://github.com/salmanfariz-26/Snag/pull/11) · [release](https://github.com/salmanfariz-26/Snag/releases/tag/v3.8.1) |
| 3.8.2 | Renamed from CodePerch to Snag, a new mark, three detection fixes. | [branch](https://github.com/salmanfariz-26/Snag/tree/rename-snag) · [PR #14](https://github.com/salmanfariz-26/Snag/pull/14) · [release](https://github.com/salmanfariz-26/Snag/releases/tag/v3.8.2) |

## How well does it work?

[Model card](ml/MODEL_CARD.md) · [Datasets](ml/DATASETS.md) · [Benchmark report](ml/BENCHMARKS.md) · [Architecture](docs/ARCHITECTURE.md) · [Changelog](CHANGELOG.md)

The argument-order model (3.6 KB) learned from real Java and Python code and real bug fixes in two public datasets. Tested on 120 real swapped-argument bugs, each scored by a model that had never seen that project, it caught 47 (39%) and flagged about 1 in 1,000 argument pairs taken from correct calls. A call with three or more arguments has several pairs, so counted per whole call that is about 1 in 400 correct calls. The previous version caught 30 (25%) at a stricter setting where the two perform about the same. It reads names only, so it misses most swaps between short or generic names. In 3.8.1 the training data was cleaned (38 correct-labelled calls that were really the buggy line, 251 synthetic swaps that real code writes that way, 4 contradictory bug fixes, and forks split across training and evaluation) and the model re-measured with every threshold chosen on separate validation projects: about 55 of 116 real bugs (47%), with 0.11% of correct argument pairs (0.26% of correct whole calls) flagged. Retrained candidates were no better at the same false-alarm rate, so the shipped model is unchanged.

The rule checks were measured too: the Python syntax check agreed with CPython on 2,296 of 2,297 injected mistakes and raised nothing on 2,581 valid real files. Across 2.7 million lines of real code the 3.3 checks raise about 2 findings per 1,000 lines.

Logic and complexity checks (3.4): the branch count matches one computed with Python's own parser on 99.94% of 74,053 real functions. On real one-line bug fixes, the rules fire on the buggy line far more often than on the fix (self-assignment 19 to 1). They add about 1 finding per 1,000 lines, almost all of them long or branchy functions.

Checks across files (3.5): on ten installed Python packages (1.56 million lines) and four JavaScript and TypeScript projects, imports were linked to the same file Python itself picks 99.65% of the time. Bugs injected into those projects were found 96 to 97% of the time: misspelled imported names, and an extra argument in a call into another file. On the unchanged code, only 3 errors were reported, all genuine.

A full review of 10,500 lines takes about 39 ms in Node on an Apple M5; after an edit, only the changed file is analysed again (about 1 ms), and the links between files are rebuilt in a few milliseconds. Verify suggestions with tests.

To run the web app locally, clone the repository and run `python3 -m http.server 8080 --bind 127.0.0.1 --directory docs` from its root. Visit [localhost](http://127.0.0.1:8080/). Opening index.html directly may prevent loading the worker. Run `node tests-web/checks.mjs` to test the engine (Node 22 or later, no packages). GitHub Actions runs the engine, Python, browser and macOS checks on every pull request (see [Architecture](docs/ARCHITECTURE.md#tests)). An optional UI smoke test, `python3 tests-web/browser.py`, requires Python Playwright with Chromium installed. To retrain or re-measure the model, follow [ml/README.md](ml/README.md#reproduce).

## Native Mac edition

**3.8.2 · macOS 14+ · SwiftUI and AppKit · Shared review engine and ML · Optional local Qwen3 via Ollama**

![A local review of a full array sort](media/local-check.png) ![A local model flags a missing quantity in a cart calculation](media/ai-review.png)

### Try the Mac app

With Apple's Command Line Tools installed, run these commands in Terminal.

```sh
git clone https://github.com/salmanfariz-26/Snag.git
cd Snag
./Start.command
```

This builds and opens an ad hoc signed app at `dist/Snag.app`. Later, open that bundle directly. If you need the Swift toolchain, run `xcode-select --install` first. Tested locally on an Apple silicon Mac. The app has no third-party Swift dependencies.

1. Select **Try the sample cart**. The short TypeScript fixture contains an empty catch, a placeholder, a full sort for one item and an index key.
2. Use the arrows to step through findings. Click **Open line** to jump to VS Code, or the folder icon to reveal the file in Finder. Copy or dismiss a note without editing your code.
3. Choose your own source folder. Local checks run every four seconds while **Watching** is on. Save a change to see updated notes. Click Watching to pause and the refresh icon for one scan.
4. Drag the header to move the panel. Collapse it to see the newest finding while you work. The close button hides the panel. Use the Snag icon in the menu bar (a small grid with one cell turned) to bring it back. The menu includes Stop reviewing and Quit.

### Optional AI review

Run [Ollama](https://ollama.com) on this Mac with the local model `qwen3:8b`. If needed, download the model once using `ollama pull qwen3:8b`. This is a separate multi-gigabyte download. The app never installs it automatically.

Select **Review with local AI**, inspect the snippets and choose a focus file. Try **Bugs**, **Optimize**, **Features**, or ask a question such as “What happens if I buy two of the same product?” Click Send to start the review. You can cancel while it runs. This version replaces the previous AI notes each time.

In the sample cart, two items priced at 10 each should total 20. The code adds 10. This is a useful way to compare a pattern check with a model that can read related fields. Answers vary. The AI can produce a convincing but incorrect test case, so run your own tests before acting.

### Mac review boundaries

- The assistant reads saved files. It never records your screen or keystrokes, edits the project, runs its code or sends changes to GitHub. **Open line** launches the installed VS Code command-line tool, falling back to Finder if unavailable.
- The local scanner runs the same engine as the browser edition for JavaScript, TypeScript, Python and Java, in one JavaScriptCore context that keeps a per-file cache. The whole selected folder is reviewed together, so findings across files (imports, calls into other files, circular imports) appear here too. Swift and a few other languages use the patterns in [Review.swift](Sources/PerchCore/Review.swift). It can miss bugs and produce false positives. It cannot establish AI authorship.
- The scanner skips hidden entries, symbolic links, several dependency and output directories, binary data, very long lines and some credential patterns. It does **not** implement Git ignore rules or guarantee secret detection. Select a narrow folder and check the preview.
- Limit per scan: 12,000 visited entries, 400 source files, roughly 4 MB total and 128 KB per file. The UI reports when the project cap is reached. Only supported extensions are considered.
- AI review sends a question and up to six numbered snippets, around 9 KB of source, to `127.0.0.1:11434/api/chat`. The app uses a fixed local model name and does not follow redirects. Your local Ollama configuration is under your control. No project history is persisted by Snag.
- The model must cite a supplied file number and a matching substring on a supplied line. Mismatches and repeated notes on one line are dropped. Checking a quote verifies its location, not its reasoning. Results are discarded if the scanned source changes during inference.

### Excluding private material

Create a file called `.perchignore` in the selected root. Give one exact relative file or directory path per line. No globbing. For example:

```text
internal
src/localConfig.ts
fixtures/private
```

### Verify the native app

```sh
swift build
swift run PerchChecks
swift run Snag --check-ui
# Optional, with local Ollama and qwen3:8b already installed
swift run Snag --check-ai
```

Run the checks from the repository root with the original Demo folder. The local checks cover line numbers, Python, stubs, unnecessary sorting, exclusions, save detection, context bounds, quote validation, duplicate blocks and the shared engine (syntax errors, security, Java argument order, logic and complexity, checks across files and cache reuse). The UI check uses a temporary file and the demo. It exercises pause, refresh, compact notifications, dismissal and navigation. The AI check additionally submits the demo and a temporary Python example to local Ollama and checks that stale results are discarded. These checks render the review panel without testing every operating system permission or external editor integration.

### Native code map

| File | Responsibility |
| --- | --- |
| [Review.swift](Sources/PerchCore/Review.swift) | Scan scope, Swift rules for other languages and duplicate detection |
| [ArgumentModel.swift](Sources/PerchCore/ArgumentModel.swift) | Shared JavaScript engine in JavaScriptCore (loads `docs/engine.js`, `structure.js`, `project.js` and the model) |
| [Intelligence.swift](Sources/PerchCore/Intelligence.swift) | Excerpt selection, Ollama requests and citation checks |
| [Session.swift](Sources/Snag/Session.swift) | Watching, cancellation, state and navigation |
| [Panel.swift](Sources/Snag/Panel.swift) | Compact strip, review cards and AI preview |
| [Entry.swift](Sources/Snag/Entry.swift) | Floating panel and menu bar |

Built as a student project by Salman Fariz A with AI-assisted development. The argument-order classifier is included. Optional Qwen3 weights are downloaded separately through Ollama.
