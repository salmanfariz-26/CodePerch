import AppKit
import PerchCore
import SwiftUI

@MainActor
final class Session: ObservableObject {
  @Published var folder: URL?
  @Published var report = Report()
  @Published var ai: [Finding] = []
  @Published var warnings = ""
  @Published var aiNote = ""
  @Published var question = ""
  @Published var reviewing = false
  @Published var scanning = false
  @Published var watching = true
  @Published var compact = false
  @Published var selected: String?
  @Published var filter: Kind?
  @Published var muted = Set<String>()
  /// Feedback on findings, kept on this Mac (docs/feedback.js through JavaScriptCore).
  var feedback = Feedback()
  @Published var learned = 0
  @Published var showRequest = false
  @Published var showInfo = false
  @Published var changed = 0
  @Published var copied = false
  @Published var focusPath: String?
  var resize: ((Bool) -> Void)?
  var hide: (() -> Void)?
  var reveal: (() -> Void)?
  private var scanEpoch = UUID()
  private var reviewEpoch = UUID()
  private var job: Task<Void, Never>?
  private var timer: Timer?
  /// Which project hidden rules belong to: a private folder id, "demo", or a session id that is never saved.
  var workspace = Feedback.sessionID()
  /// The engine's order before feedback (dismissed notes removed).
  var base: [Finding] {
    let fresh = ai.filter { !muted.contains($0.muteKey) }
    return fresh
      + report.findings.filter { local in
        !muted.contains(local.muteKey)
          && !fresh.contains(where: {
            $0.line == local.line && $0.path == local.path && $0.kind == local.kind
          })
      }
  }
  var all: [Finding] {
    _ = learned
    return feedback.order(base, project: workspace)
  }
  /// Explanations for the shown notes, compared with the engine's order of the same notes.
  var explanations: [String: Feedback.Explanation] {
    let shown = visible, ids = Set(shown.map(\.id))
    return feedback.explain(base: base.filter { ids.contains($0.id) }, ranked: shown)
  }
  func reason(_ n: Finding) -> String? { explanations[n.id]?.reason }
  func give(_ n: Finding, _ verdict: Feedback.Verdict) {
    feedback.record(n, feedback.verdict(n) == verdict ? nil : verdict)
    learned += 1
  }
  func hideRule(_ n: Finding) {
    feedback.hideRule(n.rule, project: workspace)
    selected = nil
    learned += 1
  }
  func showHidden() {
    muted = []
    filter = nil
    for rule in feedback.hiddenRules(project: workspace) { feedback.hideRule(rule, project: workspace, hidden: false) }
    learned += 1
  }
  func resetFeedback() {
    feedback.reset()
    learned += 1
  }
  var visible: [Finding] { all.filter { filter == nil || filter == $0.kind.group } }
  var active: Finding? { visible.first(where: { $0.id == selected }) ?? visible.first }
  var excerpts: [Excerpt] {
    let focus = focusPath.flatMap { path in Finding(.idea, "", "", "", path, 1) }
    return Intelligence.context(report.sources, focus: focus ?? active)
  }
  var name: String { folder?.lastPathComponent ?? "No folder" }
  func start() {
    timer = Timer.scheduledTimer(withTimeInterval: 4, repeats: true) { [weak self] _ in
      Task { @MainActor in
        guard let self, self.watching, !self.scanning, self.folder != nil else { return }
        self.scan()
      }
    }
  }
  func choose() {
    let picker = NSOpenPanel()
    picker.canChooseDirectories = true
    picker.canChooseFiles = false
    picker.allowsMultipleSelection = false
    picker.prompt = "Review folder"
    picker.message =
      "Choose a source folder. Local checks read supported files, including Git-ignored files. Use .perchignore to exclude private paths."
    if picker.runModal() == .OK, let url = picker.url { load(url) }
  }
  func demo() {
    guard let url = Bundle.main.resourceURL?.appendingPathComponent("Demo"),
      FileManager.default.fileExists(atPath: url.path)
    else {
      load(
        URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent(
          "Demo"))
      workspace = "demo"
      return
    }
    load(url)
    workspace = "demo"
  }
  func stop() {
    scanEpoch = UUID()
    scanning = false
    cancelReview()
    folder = nil
    workspace = Feedback.sessionID()
    report = Report()
    ai = []
    showInfo = false
    showRequest = false
    question = ""
    focusPath = nil
    aiNote = ""
    warnings = ""
    selected = nil
    changed = 0
    muted = []
    filter = nil
  }
  func load(_ url: URL) {
    cancelReview()
    scanEpoch = UUID()
    scanning = false
    folder = url
    workspace = Feedback.folderID(url)
    report = Report()
    selected = nil
    filter = nil
    muted = []
    ai = []
    changed = 0
    aiNote = ""
    warnings = ""
    question = ""
    showRequest = false
    showInfo = false
    focusPath = nil
    if compact { toggleCompact() }
    scan()
  }
  func scan() {
    guard let folder, !scanning else { return }
    scanning = true
    let epoch = scanEpoch
    Task {
      let result = await Task.detached(priority: .utility) {
        Result { try PerchCore.Scanner.scan(folder) }
      }.value
      guard epoch == scanEpoch else { return }
      scanning = false
      switch result {
      case .failure:
        cancelReview()
        warnings = "Cannot read this folder. Check access or choose another."
        report = Report()
        ai = []
        focusPath = nil
      case .success(let fresh):
        warnings = ""
        if report.sources != fresh.sources {
          // Compared by dismissal key, so a finding that only moved lines is not "new".
          let old = Set(report.findings.map(\.muteKey))
          let added = fresh.findings.filter { !old.contains($0.muteKey) }
          if !report.sources.isEmpty {
            changed = added.count
            if let first = added.first {
              filter = nil
              selected = first.id
            }
            if reviewing || !ai.isEmpty { aiNote = "Files changed. Run a fresh AI review." }
            if !added.isEmpty && compact { reveal?() }
          }
          if let path = focusPath, !fresh.sources.contains(where: { $0.path == path }) {
            focusPath = nil
          }
          cancelReview()
          ai = []
          muted = muted.intersection(Set(fresh.findings.map(\.muteKey)))
          showRequest = false
        }
        report = fresh
      }
    }
  }
  func toggleCompact() {
    compact.toggle()
    if !compact { changed = 0 }
    resize?(compact)
  }
  func navigate(_ step: Int) {
    guard let active, let index = visible.firstIndex(of: active) else { return }
    selected = visible[(index + step + visible.count) % visible.count].id
    changed = 0
    copied = false
  }
  func cancelReview() {
    reviewEpoch = UUID()
    job?.cancel()
    job = nil
    reviewing = false
  }
  func runReview() {
    guard !reviewing, let folder else { return }
    let items = excerpts
    let snapshot = report.sources
    let epoch = UUID()
    let query = question
    reviewEpoch = epoch
    reviewing = true
    aiNote = ""
    showRequest = false
    job = Task {
      do {
        let notes = try await Intelligence.review(items, question: query)
        try Task.checkCancellation()
        let fresh = try await Task.detached(priority: .utility) {
          try PerchCore.Scanner.scan(folder)
        }.value
        guard reviewEpoch == epoch else { return }
        guard snapshot == fresh.sources else {
          reviewing = false
          aiNote = "Source changed. Review again."
          scan()
          return
        }
        ai = notes
        if let first = notes.first {
          filter = nil
          selected = first.id
          muted.subtract(notes.map(\.id))
        }
        aiNote =
          notes.isEmpty
          ? "No AI notes matched the supplied lines."
          : "\(notes.count) AI notes · Verify before applying"
      } catch {
        guard reviewEpoch == epoch else { return }
        aiNote =
          (error as? ReviewError)?.errorDescription ?? "AI unavailable. Check Ollama and qwen3:8b."
      }
      if reviewEpoch == epoch { reviewing = false }
    }
  }
  func copyNote(_ n: Finding) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(
      "\(n.path):\(n.line) — \(n.title)\n\(n.reason)\n\(n.action)", forType: .string)
    copied = true
    Task {
      try? await Task.sleep(for: .seconds(1.6))
      copied = false
    }
  }
  func revealFile(_ n: Finding, editor: Bool) {
    guard let folder else { return }
    let url = folder.appendingPathComponent(n.path)
    let root = folder.resolvingSymlinksInPath()
    guard url.resolvingSymlinksInPath().path.hasPrefix(root.path + "/"),
      FileManager.default.fileExists(atPath: url.path)
    else {
      warnings = "File moved. Refresh the review."
      return
    }
    if editor,
      let code = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.microsoft.VSCode")
    {
      let cli = code.appendingPathComponent("Contents/Resources/app/bin/code")
      let task = Process()
      task.executableURL = cli
      task.arguments = ["--goto", url.path + ":\(n.line)"]
      if (try? task.run()) != nil { return }
    }
    NSWorkspace.shared.activateFileViewerSelecting([url])
  }
}
