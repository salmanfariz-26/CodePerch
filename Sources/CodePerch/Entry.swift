import AppKit
import PerchCore
import SwiftUI

@main struct Entry {
  @MainActor static func main() {
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.setActivationPolicy(.accessory)
    app.delegate = delegate
    if CommandLine.arguments.contains("--check-ui") || CommandLine.arguments.contains("--check-ai")
    {
      delegate.setup(testing: true)
      withExtendedLifetime(delegate) { RunLoop.main.run() }
    } else {
      DispatchQueue.main.async { delegate.setup(testing: false) }
      withExtendedLifetime(delegate) { app.run() }
    }
  }
}
final class FloatingPanel: NSPanel {
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { false }
}
@MainActor final class AppDelegate: NSObject, NSApplicationDelegate {
  var panel: FloatingPanel!
  var bar: NSStatusItem!
  let state = Session()
  func setup(testing: Bool) {
    let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1280, height: 800)
    let h = min(730, screen.height - 30)
    let rect = NSRect(x: screen.maxX - 442, y: screen.maxY - h - 30, width: 420, height: h)
    panel = FloatingPanel(
      contentRect: rect, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered,
      defer: false)
    panel.backgroundColor = .clear
    panel.isOpaque = false
    panel.hasShadow = true
    panel.isFloatingPanel = true
    panel.hidesOnDeactivate = false
    panel.isReleasedWhenClosed = false
    panel.isMovableByWindowBackground = true
    panel.level = .floating
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    panel.title = "CodePerch"
    let host = NSHostingView(rootView: PerchView(s: state))
    host.sizingOptions = []
    panel.contentView = host
    state.resize = { [weak self] on in
      guard let self else { return }
      let before = panel.frame
      let screen = panel.screen?.visibleFrame ?? screen
      let width: CGFloat = on ? 278 : 420
      let height: CGFloat = on ? 58 : min(730, screen.height - 30)
      let target = NSRect(
        x: max(screen.minX, min(before.maxX, screen.maxX) - width),
        y: max(screen.minY, min(before.maxY, screen.maxY) - height), width: width, height: height)
      panel.setFrame(target, display: true, animate: true)
    }
    state.hide = { [weak self] in self?.panel.orderOut(nil) }
    state.reveal = { [weak self] in
      if self?.panel.isVisible == true { self?.panel.orderFrontRegardless() }
    }
    if !testing {
      bar = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
      bar.button?.image = NSImage(
        systemSymbolName: "chevron.left.forwardslash.chevron.right",
        accessibilityDescription: "CodePerch")
      bar.button?.toolTip = "CodePerch · Show or hide review"
      bar.button?.target = self
      bar.button?.action = #selector(toggle)
      let main = NSMenu()
      let appMenu = NSMenu()
      let top = NSMenuItem()
      main.addItem(top)
      top.submenu = appMenu
      appMenu.addItem(
        withTitle: "Quit CodePerch", action: #selector(NSApplication.terminate(_:)),
        keyEquivalent: "q")
      let edit = NSMenu(title: "Edit")
      let editItem = NSMenuItem()
      main.addItem(editItem)
      editItem.submenu = edit
      for (title, key, sel) in [
        ("Copy", "c", "copy:"), ("Paste", "v", "paste:"), ("Cut", "x", "cut:"),
        ("Select All", "a", "selectAll:"),
      ] { edit.addItem(withTitle: title, action: NSSelectorFromString(sel), keyEquivalent: key) }
      NSApp.mainMenu = main
    }
    let args = CommandLine.arguments
    if args.contains("--demo") { state.demo() }
    state.start()
    if !testing { panel.orderFrontRegardless() }
    if args.contains("--check-ui") || args.contains("--check-ai") {
      Task {
        do {
          try await check(realAI: args.contains("--check-ai"))
          exit(0)
        } catch {
          print("Check failed:", error)
          exit(1)
        }
      }
    }
  }
  @objc func toggle(_ sender: Any) {
    if panel.isVisible { panel.orderOut(nil) } else { panel.orderFrontRegardless() }
  }
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
    panel.orderFrontRegardless()
    return true
  }
}
