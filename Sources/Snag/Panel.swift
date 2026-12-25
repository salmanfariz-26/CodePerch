import AppKit
import PerchCore
import SwiftUI

extension Color {
  static let ink = Color(red: 0.07, green: 0.083, blue: 0.113)
  static let slab = Color(red: 0.11, green: 0.125, blue: 0.16)
  static let aqua = Color(red: 0.38, green: 0.91, blue: 0.76)
  static let fog = Color(red: 0.68, green: 0.72, blue: 0.79)
  static let lilac = Color(red: 0.74, green: 0.66, blue: 1)
}
extension Kind {
  var tint: Color {
    switch self {
    case .error: Color(red: 1, green: 0.45, blue: 0.45)
    case .security: Color(red: 1, green: 0.78, blue: 0.36)
    case .issue: Color(red: 1, green: 0.63, blue: 0.48)
    case .logic: Color(red: 1, green: 0.55, blue: 0.72)
    case .complexity: Color(red: 0.7, green: 0.78, blue: 0.86)
    case .cleanup: .aqua
    case .idea: .lilac
    case .speed: .cyan
    }
  }
  var symbol: String {
    switch self {
    case .error: "xmark.octagon"
    case .security: "lock.shield"
    case .issue: "exclamationmark.triangle"
    case .logic: "arrow.triangle.branch"
    case .complexity: "square.stack.3d.up"
    case .cleanup: "sparkles"
    case .idea: "lightbulb"
    case .speed: "bolt"
    }
  }
}
// The Snag mark (docs/mark.svg): a 4 x 4 grid with one cell turned out of place.
struct Mark: View {
  static let odd = Color(red: 0.95, green: 0.72, blue: 0.02)
  var body: some View {
    Canvas { ctx, size in
      let u = size.width / 48
      for r in 0..<4 { for c in 0..<4 where !(r == 1 && c == 2) {
        let cell = CGRect(x: (5.5 + Double(c) * 10) * u, y: (5.5 + Double(r) * 10) * u, width: 7 * u, height: 7 * u)
        ctx.fill(Path(roundedRect: cell, cornerRadius: 1.6 * u), with: .color(.aqua))
      } }
      var turned = ctx
      turned.translateBy(x: 29 * u, y: 19 * u)
      turned.rotate(by: .degrees(14))
      turned.fill(Path(roundedRect: CGRect(x: -4 * u, y: -4 * u, width: 8 * u, height: 8 * u), cornerRadius: 1.8 * u), with: .color(Mark.odd))
    }
    .frame(width: 31, height: 31).accessibilityHidden(true)
  }
}
struct Click: ButtonStyle {
  var bright = false
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.font(.system(size: 12, weight: .semibold)).foregroundStyle(
      bright ? Color.ink : Color.white
    )
    .frame(maxWidth: .infinity).frame(height: 34)
    .background(
      bright ? Color.aqua : Color.white.opacity(0.09), in: RoundedRectangle(cornerRadius: 9)
    )
    .opacity(configuration.isPressed ? 0.72 : 1)
  }
}
/// A feedback verdict: quiet until chosen, then outlined in the accent.
struct Choice: ButtonStyle {
  var on = false
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.font(.system(size: 11.5, weight: .semibold))
      .foregroundStyle(on ? Color.aqua : Color.fog)
      .frame(maxWidth: .infinity).frame(height: 28)
      .background(on ? Color.aqua.opacity(0.12) : Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 8))
      .overlay(RoundedRectangle(cornerRadius: 8).stroke(on ? Color.aqua.opacity(0.7) : .clear))
      .opacity(configuration.isPressed ? 0.72 : 1)
  }
}
struct PerchView: View {
  @ObservedObject var s: Session
  private func icon(_ symbol: String, _ help: String, _ action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Image(systemName: symbol).frame(width: 23, height: 24).contentShape(Rectangle())
    }
    .buttonStyle(.plain).help(help).accessibilityLabel(help).foregroundStyle(Color.fog)
  }
  var body: some View {
    Group {
      if s.compact {
        HStack(spacing: 10) {
          Mark()
          VStack(alignment: .leading, spacing: 2) {
            Text(s.changed > 0 ? (s.active?.title ?? s.name) : s.name).lineLimit(1).fontWeight(
              .semibold)
            Text(
              s.reviewing
                ? "AI reviewing…"
                : s.changed > 0
                  ? "New · line \(s.active?.line ?? 1) · \(s.name)"
                  : "\(s.all.count) notes · \(s.watching ? "Watching" : "Paused")"
            )
            .foregroundStyle(Color.aqua).font(.caption)
          }
          Spacer()
          icon("arrow.up.left.and.arrow.down.right", "Expand", s.toggleCompact)
          icon("xmark", "Hide in menu bar") { s.hide?() }
        }.lineLimit(1).padding(.horizontal, 13).contentShape(Rectangle()).onTapGesture(count: 2) {
          s.toggleCompact()
        }
      } else {
        VStack(spacing: 0) {
          header
          Divider()
          if s.showInfo {
            helpPanel
          } else if s.folder == nil {
            welcome
          } else if s.showRequest {
            requestPanel
          } else {
            reviewPanel
          }
        }
      }
    }.frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(Color.ink).clipShape(RoundedRectangle(cornerRadius: 19))
      .overlay(RoundedRectangle(cornerRadius: 19).strokeBorder(.white.opacity(0.16), lineWidth: 1))
      .preferredColorScheme(.dark).foregroundStyle(.white).font(.system(size: 13))
  }
  private var header: some View {
    HStack(spacing: 10) {
      Mark()
      Text("Snag").font(.system(size: 17, weight: .bold, design: .rounded)).tracking(-0.35)
      Spacer()
      if s.folder != nil {
        icon("rectangle.compress.vertical", "Collapse while coding", s.toggleCompact)
      }
      Menu {
        Button("Open project…", action: s.choose)
        Button("Load sample cart", action: s.demo)
        Button("About & privacy") { s.showInfo = true }
        if s.folder != nil {
          Button("Show hidden notes") { s.showHidden() }
        }
        if !s.feedback.isEmpty {
          Button("Reset learned preferences") { s.resetFeedback() }
        }
        if s.folder != nil {
          Button("Stop reviewing") { s.stop() }
        }
        Divider()
        Button("Quit Snag") { NSApp.terminate(nil) }
      } label: {
        Image(systemName: "ellipsis.circle").foregroundStyle(Color.fog)
      }
      .menuStyle(.borderlessButton).menuIndicator(.hidden).frame(width: 23).help(
        "Project and settings")
      icon("xmark", "Hide · click the menu bar code icon to return") { s.hide?() }
    }.padding(.horizontal, 18).frame(height: 62)
  }
  private var welcome: some View {
    VStack(alignment: .leading, spacing: 19) {
      Spacer()
      HStack(spacing: 5) {
        ForEach([Color.aqua, Color.lilac, Color.orange], id: \.self) { color in
          Circle().fill(color).frame(width: 7, height: 7)
        }
      }
      Text("A second look,\nas you code.").font(.system(size: 37, weight: .bold, design: .rounded))
        .tracking(-1.1).fixedSize(horizontal: false, vertical: true)
      Text(
        "Choose a project. Get a short list of things worth checking as you save, with a line number and a next step."
      ).font(.system(size: 15)).foregroundStyle(Color.fog).lineSpacing(3)
      VStack(alignment: .leading, spacing: 12) {
        Label("Local checks and ML every 4 seconds", systemImage: "arrow.triangle.2.circlepath")
        Label("Optional AI review with Ollama", systemImage: "sparkles")
        Label("Read-only · no edits or auto-fixes", systemImage: "lock")
      }.foregroundStyle(Color.aqua).padding(.vertical, 10)
      Button(action: s.choose) { Label("Choose project", systemImage: "folder") }.buttonStyle(
        Click(bright: true))
      Button(action: s.demo) { Label("Try the sample cart", systemImage: "cart") }.buttonStyle(
        Click())
      Spacer()
      Button("What gets read?") { s.showInfo = true }.buttonStyle(.plain).foregroundStyle(Color.fog)
    }.frame(maxWidth: .infinity, alignment: .leading).padding(26)
  }
  private var helpPanel: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 17) {
        Text("About this review").font(.title2.bold())
        Text(
          "Drag the header to move the panel. Collapse it while you work. The code icon in the menu bar shows or hides it."
        )
        Text(
          "Checks run on saved source files. They use patterns and a small ML model for reversed arguments. Both can be wrong. A finding says nothing about who wrote the code. Also review any AI-generated examples, which may contain errors."
        )
        Text(
          "Limits · 400 files, about 4 MB total, 128 KB per file. Hidden files, links, common build folders and some credential-like text are skipped. Git ignores are not applied. Add relative paths to .perchignore, one per line. No wildcards."
        )
        Text(
          "Feedback · Mark a note Helpful, Not correct or Intended, or hide its rule in this project. Notes from that rule then move up or down for you, and a little of it carries to rules of the same kind. Confirmed and high-severity notes never move. Feedback stays on this Mac as rule names and counts, fades over about four months, and can be reset from the ••• menu."
        )
        Text(
          "AI review sends only the previewed excerpts and your question to Ollama at 127.0.0.1. Check the preview for secrets. The assistant never runs code from the folder. Verify all suggestions."
        )
        Button("Back") { s.showInfo = false }.buttonStyle(Click(bright: true))
      }.foregroundStyle(Color.fog).lineSpacing(4).padding(22)
    }
  }
  private var projectBar: some View {
    HStack(spacing: 9) {
      Button(action: s.choose) {
        Label(s.name, systemImage: "folder").lineLimit(1).truncationMode(.middle).font(
          .system(size: 13, weight: .semibold))
      }.buttonStyle(.plain).help("Change folder")
      Spacer()
      Button {
        s.watching.toggle()
      } label: {
        HStack(spacing: 6) {
          Circle().fill(s.watching ? Color.aqua : Color.fog).frame(width: 6, height: 6)
          Text(s.watching ? "Watching" : "Paused").font(.system(size: 11, weight: .medium))
        }
      }.buttonStyle(.plain).foregroundStyle(s.watching ? Color.aqua : Color.fog).help(
        "Pause or resume local checks")
      icon("arrow.clockwise", "Scan now", s.scan)
    }.padding(.horizontal, 18).padding(.top, 12)
  }
  private var reviewPanel: some View {
    VStack(spacing: 12) {
      projectBar
      HStack(spacing: 6) {
        chip(nil, "All")
        chip(.issue, "Bugs")
        chip(.speed, "Speed")
        chip(.cleanup, "Cleanup")
        chip(.idea, "Ideas")
        Spacer(minLength: 0)
      }.padding(.horizontal, 17)
      ScrollView {
        VStack(alignment: .leading, spacing: 12) {
          if !s.warnings.isEmpty { Text(s.warnings).foregroundStyle(.orange) }
          if let n = s.active { card(n) } else { empty }
        }.padding(.horizontal, 18).padding(.vertical, 3).frame(
          maxWidth: .infinity, alignment: .leading)
      }.id(s.active?.id)
      bottom
    }
  }
  private func chip(_ k: Kind?, _ label: String) -> some View {
    let on = s.filter == k
    let count = k == nil ? s.all.count : s.all.filter { $0.kind.group == k }.count
    return Button {
      s.filter = k
      s.selected = nil
      s.changed = 0
    } label: {
      Text("\(label) \(count)").font(.system(size: 11, weight: .semibold)).lineLimit(1)
        .padding(.horizontal, 9).frame(height: 26).foregroundStyle(on ? Color.ink : Color.fog)
        .background(on ? Color.aqua : Color.slab, in: Capsule())
    }.buttonStyle(.plain)
  }
  private var empty: some View {
    VStack(alignment: .leading, spacing: 15) {
      Image(systemName: "tray").font(.title).foregroundStyle(Color.aqua)
      Text(
        s.scanning
          ? "Reading files…"
          : s.report.sources.isEmpty
            ? "No supported source files"
            : s.filter == .idea ? "Explore feature ideas" : "No matching notes"
      ).font(.title2.bold())
      Text(
        s.report.sources.isEmpty
          ? "Choose a folder with supported source files, or try the sample cart from the menu."
          : "Try a local AI review for deeper feedback. You can ask a specific question before sending the excerpts."
      ).foregroundStyle(Color.fog)
      if !s.muted.isEmpty {
        Button("Show hidden notes") { s.showHidden() }.buttonStyle(Click())
      }
    }.padding(.vertical, 28)
  }
  private func card(_ n: Finding) -> some View {
    VStack(alignment: .leading, spacing: 11) {
      HStack(spacing: 7) {
        Label(n.kind.name, systemImage: n.kind.symbol).foregroundStyle(n.kind.tint)
        Text("·").foregroundStyle(Color.fog)
        Text(n.fromModel ? "Qwen3 · AI" : (n.fromClassifier ? "Local ML" : "Local check") + " · " + n.certainty.name)
          .foregroundStyle(Color.fog)
        Spacer()
        Text("\((s.visible.firstIndex(of:n) ?? 0)+1) / \(s.visible.count)").monospacedDigit()
          .foregroundStyle(Color.fog)
        icon("chevron.left", "Previous note") { s.navigate(-1) }
        icon("chevron.right", "Next note") { s.navigate(1) }
      }.font(.system(size: 12, weight: .semibold))
      Text(n.title).font(.system(size: 21, weight: .semibold)).tracking(-0.45).fixedSize(
        horizontal: false, vertical: true)
      Text(n.reason).font(.system(size: 13)).foregroundStyle(Color.fog).lineSpacing(2).fixedSize(
        horizontal: false, vertical: true
      ).textSelection(.enabled)
      if !n.why.isEmpty {
        Text(n.why).font(.system(size: 12.5)).foregroundStyle(Color.fog.opacity(0.85)).lineSpacing(2)
          .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
      }
      if let why = s.reason(n) {
        Label(why, systemImage: "person.crop.circle.badge.checkmark").font(.system(size: 12))
          .foregroundStyle(Color.fog).fixedSize(horizontal: false, vertical: true)
      }
      codeBox(n)
      Text(n.kind == .idea ? "HOW TO START" : "SUGGESTED CHANGE").font(
        .system(size: 10, weight: .bold)
      ).tracking(1.1).foregroundStyle(Color.aqua)
      Text(n.action.replacingOccurrences(of: "`", with: "")).lineSpacing(2).fixedSize(
        horizontal: false, vertical: true
      ).textSelection(.enabled)
    }
  }
  private func codeBox(_ n: Finding) -> some View {
    VStack(spacing: 0) {
      HStack {
        Text("\(n.path):\(n.line)").lineLimit(1).truncationMode(.middle)
        Spacer()
        icon("folder", "Reveal in Finder") { s.revealFile(n, editor: false) }
      }.font(.system(size: 11, weight: .medium, design: .monospaced)).foregroundStyle(Color.fog)
        .padding(.horizontal, 10).padding(.vertical, 4)
      Divider()
      if let file = s.report.sources.first(where: { $0.path == n.path }),
        file.lines.indices.contains(n.line - 1)
      {
        Group {
          VStack(alignment: .leading, spacing: 0) {
            ForEach(max(1, n.line - 1)...min(n.line + 1, file.lines.count), id: \.self) { i in
              HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(String(i)).frame(width: 26, alignment: .trailing).foregroundStyle(
                  i == n.line ? n.kind.tint : Color.fog.opacity(0.65))
                Text(file.lines[i - 1]).lineLimit(4).fixedSize(horizontal: false, vertical: true)
                  .textSelection(.enabled).foregroundStyle(i == n.line ? Color.white : Color.fog)
              }.padding(.trailing, 9).padding(.vertical, 4).frame(
                maxWidth: .infinity, alignment: .leading
              ).background(i == n.line ? n.kind.tint.opacity(0.13) : .clear)
            }
          }.font(.system(size: 11.5, design: .monospaced)).padding(.vertical, 6)
        }
      }
    }.background(Color.slab, in: RoundedRectangle(cornerRadius: 11)).clipShape(
      RoundedRectangle(cornerRadius: 11))
  }
  private var bottom: some View {
    VStack(spacing: 10) {
      if let n = s.active {
        HStack(spacing: 8) {
          Button {
            s.revealFile(n, editor: true)
          } label: {
            Label("Open line", systemImage: "arrow.up.right")
          }.buttonStyle(Click())
          Button {
            s.copyNote(n)
          } label: {
            Label(s.copied ? "Copied" : "Copy note", systemImage: "doc.on.doc")
          }.buttonStyle(Click())
          Menu {
            Button("Hide this one") {
              s.muted.insert(n.muteKey)
              s.selected = nil
            }
            Button(s.feedback.pinned(n) ? "Confirmed and high-severity rules stay visible" : "Hide this rule in this project") {
              s.hideRule(n)
            }.disabled(s.feedback.pinned(n))
          } label: {
            Image(systemName: "eye.slash").foregroundStyle(Color.fog)
          }.menuStyle(.borderlessButton).menuIndicator(.hidden).frame(width: 23).help("Hide")
            .accessibilityLabel("Hide")
        }
        HStack(spacing: 6) {
          let chosen = { _ = s.learned; return s.feedback.verdict(n) }()
          ForEach(Feedback.Verdict.allCases, id: \.self) { v in
            Button(v.name) { s.give(n, v) }.buttonStyle(Choice(on: chosen == v))
              .accessibilityAddTraits(chosen == v ? .isSelected : [])
              .help(s.feedback.pinned(n) ? "Saved. This note keeps its place." : "Saved on this Mac. Changes how this rule is ranked for you.")
          }
        }
      }
      if !s.aiNote.isEmpty {
        Text(s.aiNote).font(.caption).foregroundStyle(Color.fog).frame(
          maxWidth: .infinity, alignment: .leading)
      }
      if s.reviewing {
        HStack {
          ProgressView().controlSize(.small)
          Text("Reviewing with Qwen3…")
          Spacer()
          Button("Cancel") {
            s.cancelReview()
            s.aiNote = "AI review cancelled."
          }.buttonStyle(.plain)
        }.frame(height: 34)
      } else {
        Button {
          s.focusPath = nil
          s.question =
            s.filter == .idea
            ? "Suggest two specific user-facing features, kind idea. Anchor each to a different line."
            : ""
          s.showRequest = true
        } label: {
          Label("Review with local AI", systemImage: "sparkles")
        }.buttonStyle(Click(bright: true)).disabled(s.report.sources.isEmpty)
      }
      HStack {
        Text(
          "\(s.report.sources.count) files · \(s.report.excluded) exclusions\(s.report.limited ? " · Limit reached" : "")"
        )
        Spacer()
        Button("How it works") { s.showInfo = true }.buttonStyle(.plain)
      }.font(.caption).foregroundStyle(Color.fog)
    }.padding(.horizontal, 18).padding(.top, 9).padding(.bottom, 15).background(
      .white.opacity(0.022))
  }
  private var requestPanel: some View {
    VStack(alignment: .leading, spacing: 13) {
      HStack {
        Text("Local AI review").font(.title2.bold())
        Spacer()
        Button("Back") { s.showRequest = false }.buttonStyle(.plain).foregroundStyle(Color.aqua)
      }
      Text(
        "Only these snippets and your question go to Qwen3 8B via local Ollama. Check for private data before sending."
      ).foregroundStyle(Color.fog).lineSpacing(2)
      TextField("Ask about a change, bug or feature…", text: $s.question, axis: .vertical)
        .lineLimit(1...3).textFieldStyle(.plain).padding(10).background(
          Color.slab, in: RoundedRectangle(cornerRadius: 9)
        )
        .onChange(of: s.question) { _, v in if v.count > 280 { s.question = String(v.prefix(280)) }
        }
      HStack {
        ForEach(["Bugs", "Optimize", "Features"], id: \.self) { item in
          Button(item) {
            s.question =
              item == "Bugs"
              ? "Identify incorrect behavior. For each issue give a failing example and a concrete fix."
              : item == "Optimize"
                ? "Find unnecessary work. Explain the tradeoffs and how to measure the improvement."
                : "Suggest two concrete user-facing features as kind idea. Use two different lines and specify what to add."
          }.buttonStyle(Click())
        }
      }
      Picker("Focus", selection: $s.focusPath) {
        Text("Current note").tag(String?.none)
        ForEach(s.report.sources, id: \.path) { file in Text(file.path).tag(Optional(file.path)) }
      }
      ScrollView {
        VStack(alignment: .leading, spacing: 12) {
          ForEach(s.excerpts, id: \.label) { e in
            Text(e.label).foregroundStyle(Color.aqua).fontWeight(.medium)
            Text(e.text).font(.system(size: 11, design: .monospaced)).foregroundStyle(Color.fog)
              .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
          }
        }.frame(maxWidth: .infinity, alignment: .leading)
      }.padding(10).background(Color.slab, in: RoundedRectangle(cornerRadius: 10))
      Button("Send \(s.excerpts.count) excerpts to local Ollama", action: s.runReview).buttonStyle(
        Click(bright: true)
      ).disabled(s.excerpts.isEmpty)
    }.padding(19)
  }
}
