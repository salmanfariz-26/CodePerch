import AppKit
import PerchCore
import SwiftUI

extension AppDelegate {
  // Run explicitly via --check-ui or --check-ai. Never touches a user's project.
  func check(realAI: Bool) async throws {
    let temp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: temp) }
    let file = temp.appendingPathComponent("values.py")
    func write(_ body: String) throws {
      try body.write(to: file, atomically: true, encoding: .utf8)
    }
    func waitForScan() async throws {
      for _ in 0..<200 where state.scanning { try await Task.sleep(for: .milliseconds(20)) }
      precondition(!state.scanning)
    }
    try write("a = min(items)")
    state.load(temp)
    try await waitForScan()
    precondition(state.all.isEmpty && state.report.sources.count == 1)
    state.watching = false
    try write("a = sorted(items)[0]")
    try await Task.sleep(for: .milliseconds(4250))
    precondition(state.all.isEmpty)
    state.toggleCompact()
    state.watching = true
    try await Task.sleep(for: .milliseconds(4250))
    precondition(state.active?.kind == .speed && state.changed == 1 && panel.frame.height == 58)
    state.toggleCompact()
    state.muted.insert(state.active!.muteKey)
    precondition(state.all.isEmpty)
    state.demo()
    try await waitForScan()
    precondition(state.report.sources.count == 2 && state.all.count == 6)
    let second = state.visible[1].id
    state.navigate(1)
    precondition(state.active?.id == second)
    state.filter = .speed
    precondition(state.visible.count == 1 && state.active?.kind == .speed)
    state.filter = nil
    // Feedback, in a throwaway store so the check never touches real preferences.
    let suite = "perch-smoke-\(UUID().uuidString)"
    state.feedback = Feedback(defaults: UserDefaults(suiteName: suite)!)
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let order = state.visible.map(\.id)
    let movable = state.visible.first { !state.feedback.pinned($0) }!
    state.give(movable, .incorrect)
    precondition(state.visible.last?.id == movable.id && state.reason(movable) != nil)
    state.give(movable, .incorrect)
    precondition(state.visible.map(\.id) == order)
    state.give(movable, .helpful)
    state.selected = movable.id
    print("Pause, watch, compact alert, dismiss, demo, navigation and feedback passed.")
    if realAI {
      state.runReview()
      state.stop()
      precondition(state.report.sources.isEmpty && !state.reviewing)
      state.demo()
      try await waitForScan()
      if CommandLine.arguments.contains("--ideas") {
        state.question =
          "Suggest two concrete user-facing features as kind idea. Use two different lines and specify what to add."
      }
      state.runReview()
      while state.reviewing { try await Task.sleep(for: .milliseconds(200)) }
      print(state.aiNote)
      for n in state.ai { print(n.kind.rawValue, n.path, n.line, n.title, n.action) }
      guard !state.ai.isEmpty else { throw CocoaError(.fileReadUnknown) }
    }
    panel.setContentSize(NSSize(width: 420, height: 730))
    try await Task.sleep(for: .milliseconds(500))
    if let host = panel.contentView, let rep = host.bitmapImageRepForCachingDisplay(in: host.bounds)
    {
      host.cacheDisplay(in: host.bounds, to: rep)
      let path = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
        .appendingPathComponent(".build/\(realAI ? "model" : "panel").png")
      try rep.representation(using: .png, properties: [:])?.write(to: path)
    }
    // A result for the previous document must not survive a save, even if polling is paused.
    if realAI {
      state.watching = false
      state.load(temp)
      try await waitForScan()
      state.runReview()
      try write("a = min(items)")
      while state.reviewing { try await Task.sleep(for: .milliseconds(200)) }
      try await waitForScan()
      print("After save:", state.aiNote)
      precondition(state.ai.isEmpty && state.aiNote.contains("changed"))
    }
    print("Interface checks passed")
  }
}
