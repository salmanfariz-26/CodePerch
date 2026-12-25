import CryptoKit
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
  /// Why a shown finding is where it is, read from its position before and after ranking.
  public struct Explanation: Sendable {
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
  /// Keeps the full state in memory; what is saved leaves out session-scoped projects.
  private func store(_ value: JSValue?) {
    guard let api, let value, let full = context?.objectForKeyedSubscript("JSON")?.invokeMethod("stringify", withArguments: [value])?.toString(),
      let saved = api.invokeMethod("save", withArguments: [value])?.toString()
    else { return }
    state = full
    defaults.set(saved, forKey: key)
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
    store(api.invokeMethod("hideRule", withArguments: [s, project, rule, hidden]))
  }

  public func hiddenRules(project: String) -> [String] {
    lock.lock()
    defer { lock.unlock() }
    guard let api = load(), let s = api.invokeMethod("load", withArguments: [state]),
      let rules = s.forProperty("hiddenRules")?.forProperty(project)?.toArray() as? [String]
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
  public func order(_ findings: [Finding], project: String) -> [Finding] {
    lock.lock()
    defer { lock.unlock() }
    guard let api = load(), let s = api.invokeMethod("load", withArguments: [state]),
      let result = api.invokeMethod(
        "apply", withArguments: [s, findings.enumerated().map { note($1, $0) }, project]),
      let rows = result.forProperty("notes")?.toArray() as? [[String: Any]]
    else { return findings }
    return rows.compactMap { row in
      guard let i = row["index"] as? Int, findings.indices.contains(i) else { return nil }
      return findings[i]
    }
  }

  /// Explanations for `ranked`, compared with `base`, the engine's order of the same shown findings.
  public func explain(base: [Finding], ranked: [Finding]) -> [String: Explanation] {
    lock.lock()
    defer { lock.unlock() }
    let keyed = { (list: [Finding]) in list.map { f -> [String: Any] in var n = self.note(f); n["key"] = f.id; return n } }
    guard let api = load(), let s = api.invokeMethod("load", withArguments: [state]),
      let rows = api.invokeMethod("explain", withArguments: [s, keyed(base), keyed(ranked)])?.toArray() as? [[String: Any]],
      rows.count == ranked.count
    else { return [:] }
    var out = [String: Explanation]()
    for (f, row) in zip(ranked, rows) where row["reason"] is String {
      out[f.id] = Explanation(reason: row["reason"] as? String, lower: row["demoted"] as? Bool ?? false)
    }
    return out
  }

  /// A project id that is never saved: for reviews with no lasting identity.
  public static func sessionID() -> String { "session:" + UUID().uuidString }

  /// A durable, private id for a folder: a salted SHA-256 of its volume UUID and
  /// file identifier (so it survives renames and moves on the same volume), or of
  /// its resolved path if those are unavailable. The salt is random per install,
  /// so the id cannot be traced back to a path. Two folders with the same name
  /// always get different ids.
  public static func folderID(_ url: URL, defaults: UserDefaults = .standard) -> String {
    let saltKey = "perch-workspace-salt"
    var salt = defaults.string(forKey: saltKey) ?? ""
    if salt.isEmpty {
      salt = Data((0..<32).map { _ in UInt8.random(in: 0...255) }).base64EncodedString()
      defaults.set(salt, forKey: saltKey)
    }
    let resolved = url.standardizedFileURL.resolvingSymlinksInPath()
    let values = try? resolved.resourceValues(forKeys: [.volumeUUIDStringKey, .fileIdentifierKey])
    let identity: String
    if let volume = values?.volumeUUIDString, let file = values?.fileIdentifier {
      identity = "volume:\(volume) file:\(file)"
    } else {
      identity = "path:" + resolved.path
    }
    let digest = SHA256.hash(data: Data((salt + "|" + identity).utf8))
    return "folder:" + digest.prefix(16).map { String(format: "%02x", $0) }.joined()
  }
}
