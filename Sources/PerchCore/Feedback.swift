import Foundation
import JavaScriptCore

/// Local feedback learning for the Mac app. The ranking runs docs/feedback.js in
/// its own JavaScriptCore context, the same code the browser uses. The state is
/// kept in UserDefaults as rule names, counts and fingerprint hashes: no code,
/// file names or paths. Nothing is sent anywhere.
public final class Feedback: @unchecked Sendable {
  public enum Verdict: String, CaseIterable, Sendable {
    case helpful, incorrect, intentional
    public var name: String {
      switch self {
      case .helpful: "Helpful"
      case .incorrect: "Not correct"
      case .intentional: "Intended"
      }
    }
  }
  public struct Placed: Sendable {
    public let finding: Finding
    /// Why feedback moved it, or nil if it is where the engine put it.
    public let reason: String?
    public let lower: Bool
  }

  private let defaults: UserDefaults
  private let key = "perch-feedback-v1"
  private let lock = NSLock()
  private var context: JSContext?
  private var api: JSValue?
  private var state: String

  public init(defaults: UserDefaults = .standard) {
    self.defaults = defaults
    state = defaults.string(forKey: key) ?? ""
  }

  private func load() -> JSValue? {
    if let api { return api }
    let bundle = Bundle.main.url(forResource: "CodePerch_PerchCore", withExtension: "bundle")
      .flatMap { Bundle(url: $0) } ?? Bundle.module
    guard let made = JSContext(), let url = bundle.url(forResource: "feedback", withExtension: "js"),
      let code = try? String(contentsOf: url, encoding: .utf8)
    else { return nil }
    made.evaluateScript(code)
    guard made.exception == nil, let value = made.objectForKeyedSubscript("PerchFeedback"), value.isObject
    else { return nil }
    context = made
    api = value
    // A broken or old store starts fresh.
    state = value.invokeMethod("save", withArguments: [value.invokeMethod("load", withArguments: [state]) as Any])?
      .toString() ?? ""
    return value
  }

  private func note(_ f: Finding, _ index: Int = 0) -> [String: Any] {
    [
      "rule": f.rule, "kind": f.kind.name, "certainty": f.certainty.rawValue, "severity": f.severity,
      "fingerprint": f.muteKey, "line": f.line, "title": f.title, "index": index,
    ]
  }
  private func store(_ value: JSValue?) {
    guard let api, let value, let text = api.invokeMethod("save", withArguments: [value])?.toString() else { return }
    state = text
    defaults.set(text, forKey: key)
  }

  /// Confirmed, syntax-error and high-severity findings never move or hide.
  public func pinned(_ f: Finding) -> Bool {
    f.certainty == .confirmed || f.kind == .error || f.severity == "high"
  }

  public func verdict(_ f: Finding) -> Verdict? {
    lock.lock()
    defer { lock.unlock() }
    guard let api = load(), let s = api.invokeMethod("load", withArguments: [state]),
      let v = api.invokeMethod("verdictOf", withArguments: [s, note(f)]), v.isString
    else { return nil }
    return Verdict(rawValue: v.toString())
  }

  /// Records a verdict; the same verdict again (or nil) takes it back.
  public func record(_ f: Finding, _ verdict: Verdict?) {
    lock.lock()
    defer { lock.unlock() }
    guard let api = load(), let s = api.invokeMethod("load", withArguments: [state]) else { return }
    store(api.invokeMethod("record", withArguments: [s, note(f), verdict?.rawValue ?? NSNull()]))
  }

  public func hideRule(_ rule: String, project: String, hidden: Bool = true) {
    lock.lock()
    defer { lock.unlock() }
    guard let api = load(), let s = api.invokeMethod("load", withArguments: [state]) else { return }
    store(api.invokeMethod("hideRule", withArguments: [s, Feedback.hash(project), rule, hidden]))
  }

  public func hiddenRules(project: String) -> [String] {
    lock.lock()
    defer { lock.unlock() }
    guard let api = load(), let s = api.invokeMethod("load", withArguments: [state]),
      let rules = s.forProperty("hiddenRules")?.forProperty(Feedback.hash(project))?.toArray() as? [String]
    else { return [] }
    return rules
  }

  public func reset() {
    lock.lock()
    defer { lock.unlock() }
    guard let api = load() else { return }
    store(api.invokeMethod("empty", withArguments: []))
  }

  public var isEmpty: Bool {
    lock.lock()
    defer { lock.unlock() }
    guard let api = load(), let s = api.invokeMethod("load", withArguments: [state]) else { return true }
    return (s.forProperty("updated")?.toDouble() ?? 0) == 0
  }

  /// The findings in the order this person's feedback gives, without hidden rules.
  public func order(_ findings: [Finding], project: String) -> [Placed] {
    lock.lock()
    defer { lock.unlock() }
    guard let api = load(), let s = api.invokeMethod("load", withArguments: [state]),
      let result = api.invokeMethod(
        "apply", withArguments: [s, findings.enumerated().map { note($1, $0) }, Feedback.hash(project)]),
      let rows = result.forProperty("notes")?.toArray() as? [[String: Any]]
    else { return findings.map { Placed(finding: $0, reason: nil, lower: false) } }
    return rows.compactMap { row in
      guard let i = row["index"] as? Int, findings.indices.contains(i) else { return nil }
      let personal = row["personal"] as? [String: Any]
      return Placed(
        finding: findings[i], reason: personal?["reason"] as? String,
        lower: personal?["demoted"] as? Bool ?? false)
    }
  }

  /// Project names are stored as hashes (FNV-1a, as in the web app).
  static func hash(_ text: String) -> String {
    var h: UInt32 = 0x811c_9dc5
    for unit in ("project:" + text).utf16 { h = (h ^ UInt32(unit)) &* 0x0100_0193 }
    return String(h, radix: 36)
  }
}
