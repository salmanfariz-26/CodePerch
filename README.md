# CodePerch

[**Open CodePerch in your browser →**](https://salmanfariz-26.github.io/CodePerch/)

Review saved code or paste a snippet. See the exact line, why it matters and what to try next. A small trained model and local checks run on your device without an account, API key, GPU or Ollama installation.

## Browser edition

1. Try the checkout demo. The first finding flags a shipping label with the city and country reversed. Open **Ideas** to see a feature suggestion.
2. Choose **Paste code**, **Open folder** or **••• → Select files**. Start with a small source folder. On phones, pasting a snippet is the easiest way to try it.
3. Use **Float** if available. On supported desktop browsers, the review stays above your editor. **Watching** checks for saved changes every five seconds while the tab is running. Click it to pause. Background tabs may be throttled. Other browsers review a snapshot. Re-select files after editing.
4. Navigate with the arrow keys, filter, copy a note, dismiss or restore findings. Choose **••• → Clear workspace** to remove the current review.

The app runs in modern browsers on desktop and mobile. Features are detected individually. The browser loads static assets from GitHub Pages, then reads source locally in memory. There is no project upload, tracking script or account system. Project text is displayed as text and never executed. Files are read-only. When you use **Copy note**, review details can enter your system clipboard.

**Coverage.** JavaScript, TypeScript, JSX, TSX and Python have the broadest checks. Swift, Java, Kotlin, C# and Rust have a few patterns. The web edition combines a classifier for possible argument swaps with rules for specific risks, inefficient sorts, unfinished paths, repeated code and contextual feature ideas. It cannot identify AI authorship. Open-ended Q&A is available separately in the Mac app with Ollama.

**Limits.** Folder scans consider up to 12,000 entries, 400 source files, 128 KB per file and 4 MB of source. Web imports skip some secret patterns, hidden paths, dependency directories and unusually long files or lines. Pasting bypasses file exclusions. A root `.perchignore` applies to folder selection when the browser exposes that file. Git ignore rules are not applied. Read the scope notice and choose folders carefully.

## How well does the model work?

[Training data, evaluation and limitations](ml/README.md) · [Browser source](docs/) · [Tests](tests-web/)

A logistic regression model learned from 384 synthetic examples generated from 32 original rows. It caught 24 of 30 intentionally reversed calls and flagged none of 30 correctly ordered calls in a small synthetic evaluation. That sample says little about real-world performance. Verify suggestions with tests.

To run the web app locally, clone the repository and run `python3 -m http.server 8080 --bind 127.0.0.1 --directory docs` from its root. Visit [localhost](http://127.0.0.1:8080/). Opening index.html directly may prevent loading the worker. An optional UI smoke test, `python3 tests-web/browser.py`, requires Python Playwright with Chromium installed.

## Native Mac edition

**v0.2 · macOS 14+ · SwiftUI and AppKit · Built-in ML · Optional local Qwen3 via Ollama**

![A local review of a full array sort](media/local-check.png) ![A local model flags a missing quantity in a cart calculation](media/ai-review.png)

### Try the Mac app

With Apple's Command Line Tools installed, run these commands in Terminal.

```sh
git clone https://github.com/salmanfariz-26/CodePerch.git
cd CodePerch
./Start.command
```

This builds and opens an ad hoc signed app at `dist/CodePerch.app`. Later, open that bundle directly. If you need the Swift toolchain, run `xcode-select --install` first. Tested locally on an Apple silicon Mac. The app has no third-party Swift dependencies.

1. Select **Try the sample cart**. The short TypeScript fixture contains an empty catch, a placeholder, a full sort for one item and an index key.
2. Use the arrows to step through findings. Click **Open line** to jump to VS Code, or the folder icon to reveal the file in Finder. Copy or dismiss a note without editing your code.
3. Choose your own source folder. Local checks run every four seconds while **Watching** is on. Save a change to see updated notes. Click Watching to pause and the refresh icon for one scan.
4. Drag the header to move the panel. Collapse it to see the newest finding while you work. The close button hides the panel. Use the code icon in the menu bar to bring it back. The menu includes Stop reviewing and Quit.

### Optional AI review

Run [Ollama](https://ollama.com) on this Mac with the local model `qwen3:8b`. If needed, download the model once using `ollama pull qwen3:8b`. This is a separate multi-gigabyte download. The app never installs it automatically.

Select **Review with local AI**, inspect the snippets and choose a focus file. Try **Bugs**, **Optimize**, **Features**, or ask a question such as “What happens if I buy two of the same product?” Click Send to start the review. You can cancel while it runs. This version replaces the previous AI notes each time.

In the sample cart, two items priced at 10 each should total 20. The code adds 10. This is a useful way to compare a pattern check with a model that can read related fields. Answers vary. The AI can produce a convincing but incorrect test case, so run your own tests before acting.

### Mac review boundaries

- The assistant reads saved files. It never records your screen or keystrokes, edits the project, runs its code or sends changes to GitHub. **Open line** launches the installed VS Code command-line tool, falling back to Finder if unavailable.
- The local scanner runs the shared ML classifier, uses text patterns and compares six-line blocks across files. It can miss bugs and produce false positives. It cannot establish AI authorship. Rules cover a subset of JavaScript, TypeScript, React, Python, Swift and a few other languages. See [the rules](Sources/PerchCore/Review.swift).
- The scanner skips hidden entries, symbolic links, several dependency and output directories, binary data, very long lines and some credential patterns. It does **not** implement Git ignore rules or guarantee secret detection. Select a narrow folder and check the preview.
- Limit per scan: 12,000 visited entries, 400 source files, roughly 4 MB total and 128 KB per file. The UI reports when the project cap is reached. Only supported extensions are considered.
- AI review sends a question and up to six numbered snippets, around 9 KB of source, to `127.0.0.1:11434/api/chat`. The app uses a fixed local model name and does not follow redirects. Your local Ollama configuration is under your control. No project history is persisted by CodePerch.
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
swift run CodePerch --check-ui
# Optional, with local Ollama and qwen3:8b already installed
swift run CodePerch --check-ai
```

Run the checks from the repository root with the original Demo folder. The local checks cover line numbers, Python, stubs, unnecessary sorting, exclusions, save detection, context bounds, quote validation and duplicate blocks. The UI check uses a temporary file and the demo. It exercises pause, refresh, compact notifications, dismissal and navigation. The AI check additionally submits the demo and a temporary Python example to local Ollama and checks that stale results are discarded. These checks render the review panel without testing every operating system permission or external editor integration.

### Native code map

| File | Responsibility |
| --- | --- |
| [Review.swift](Sources/PerchCore/Review.swift) | Scan scope, local rules and duplicate detection |
| [Intelligence.swift](Sources/PerchCore/Intelligence.swift) | Excerpt selection, Ollama requests and citation checks |
| [Session.swift](Sources/CodePerch/Session.swift) | Watching, cancellation, state and navigation |
| [Panel.swift](Sources/CodePerch/Panel.swift) | Compact strip, review cards and AI preview |
| [Entry.swift](Sources/CodePerch/Entry.swift) | Floating panel and menu bar |

Built as a student project by Salman Fariz A with AI-assisted development. The argument-order classifier is included. Optional Qwen3 weights are downloaded separately through Ollama.
