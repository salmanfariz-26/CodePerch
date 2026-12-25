import Foundation
import JavaScriptCore

// The shared review engine (docs/engine.js and the scripts it uses, with
// @babel/parser for JavaScript and TypeScript syntax trees) runs
// here in JavaScriptCore, the same code the browser runs in its worker. One
// context is created on first use and kept, so later scans reuse the per-file
// cache inside the engine and only changed files are analysed again.
// Only packaged scripts are evaluated. User source is passed as string data.
enum SharedEngine {
  static let languages: Set<String> = ["ts", "js", "jsx", "tsx", "cjs", "mjs", "py", "java"]
  private static let lock = NSLock()
  nonisolated(unsafe) private static var context: JSContext?
  nonisolated(unsafe) private static var session: JSValue?

  static func handles(_ path: String) -> Bool {
    languages.contains((path as NSString).pathExtension.lowercased()) || isProjectConfig(path)
  }

  /// tsconfig.json and jsconfig.json (also tsconfig.base.json and similar): the engine reads their
  /// path aliases and never reviews them as code.
  static func isProjectConfig(_ path: String) -> Bool {
    let name = (path as NSString).lastPathComponent.lowercased()
    return (name.hasPrefix("tsconfig") || name.hasPrefix("jsconfig")) && name.hasSuffix(".json")
  }

  private static func load() throws -> JSValue {
    if let session { return session }
    let bundle = Bundle.main.url(forResource: "CodePerch_PerchCore", withExtension: "bundle")
      .flatMap { Bundle(url: $0) } ?? Bundle.module
    guard let made = JSContext() else { throw CocoaError(.executableLoad) }
    for name in ["babel-parser", "pairs", "model", "structure", "project", "semantic", "engine"] {
      guard let url = bundle.url(forResource: name, withExtension: "js") else {
        throw CocoaError(.fileNoSuchFile)
      }
      made.evaluateScript(try String(contentsOf: url, encoding: .utf8))
      if made.exception != nil { throw CocoaError(.executableLoad) }
    }
    guard let value = made.evaluateScript("PerchEngine.session()"), value.isObject else {
      throw CocoaError(.executableLoad)
    }
    context = made
    session = value
    return value
  }

  static func review(_ sources: [Source]) throws -> [Finding] {
    let files = sources.filter { handles($0.path) }
    guard !files.isEmpty else { return [] }
    lock.lock()
    defer { lock.unlock() }
    let engine = try load()
    let input = files.map { ["path": $0.path, "text": $0.lines.joined(separator: "\n")] }
    guard let result = engine.invokeMethod("review", withArguments: [input]),
      let rows = result.forProperty("notes")?.toArray() as? [[String: Any]]
    else { throw CocoaError(.executableLoad) }
    var findings = [Finding]()
    for row in rows {
      guard let path = row["path"] as? String, let line = row["line"] as? Int,
        let title = row["title"] as? String, let reason = row["reason"] as? String,
        let action = row["action"] as? String,
        let source = files.first(where: { $0.path == path }), source.lines.indices.contains(line - 1)
      else { continue }
      // A suggestion is a whole corrected line (or an expression); shown without its indentation.
      let fix = (row["suggestion"] as? String).map { s -> String in
        let code = s.trimmingCharacters(in: .whitespaces)
        return code.isEmpty ? "" : " Suggested: " + code
      } ?? ""
      findings.append(
        Finding(
          Kind(engine: row["kind"] as? String), title, reason, action + fix, path, line,
          classifier: row["ml"] as? Bool ?? false,
          certainty: Certainty(rawValue: row["certainty"] as? String ?? "") ?? .likely,
          why: row["why"] as? String ?? "",
          identity: row["id"] as? String ?? "", fingerprint: row["fingerprint"] as? String ?? "",
          rule: row["rule"] as? String ?? "", severity: row["severity"] as? String ?? ""))
    }
    return findings
  }
}
