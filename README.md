# CodePerch

A floating macOS code reviewer that stays beside your editor. Choose a project, save a change, and see the file, line, reason and suggested fix. Collapse it to a small status strip while you work.

**v0.1 · macOS 14+ · SwiftUI and AppKit · Optional local Qwen3 via Ollama**

![A local review of a full array sort](media/local-check.png) ![A local model flags a missing quantity in a cart calculation](media/ai-review.png)

## Try it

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

## Boundaries

- The assistant reads saved files. It never records your screen or keystrokes, edits the project, runs its code or sends changes to GitHub. **Open line** launches the installed VS Code command-line tool, falling back to Finder if unavailable.
- The local scanner uses text patterns and compares six-line blocks across files. It can miss bugs and produce false positives. It cannot establish AI authorship. Rules cover a subset of JavaScript, TypeScript, React, Python, Swift and a few other languages. See [the rules](Sources/PerchCore/Review.swift).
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

## Verify locally

```sh
swift build
swift run PerchChecks
swift run CodePerch --check-ui
# Optional, with local Ollama and qwen3:8b already installed
swift run CodePerch --check-ai
```

Run the checks from the repository root with the original Demo folder. The local checks cover line numbers, Python, stubs, unnecessary sorting, exclusions, save detection, context bounds, quote validation and duplicate blocks. The UI check uses a temporary file and the demo. It exercises pause, refresh, compact notifications, dismissal and navigation. The AI check additionally submits the demo and a temporary Python example to local Ollama and checks that stale results are discarded. These checks render the review panel without testing every operating system permission or external editor integration.

## Code map

| File | Responsibility |
| --- | --- |
| [Review.swift](Sources/PerchCore/Review.swift) | Scan scope, local rules and duplicate detection |
| [Intelligence.swift](Sources/PerchCore/Intelligence.swift) | Excerpt selection, Ollama requests and citation checks |
| [Session.swift](Sources/CodePerch/Session.swift) | Watching, cancellation, state and navigation |
| [Panel.swift](Sources/CodePerch/Panel.swift) | Compact strip, review cards and AI preview |
| [Entry.swift](Sources/CodePerch/Entry.swift) | Floating panel and menu bar |

Built as a student project by Salman Fariz A with AI-assisted development. The local model is pretrained and is not distributed with this project.
