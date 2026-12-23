import Foundation
import JavaScriptCore

// The same small classifier runs in a Web Worker and in JavaScriptCore.
// Only packaged scripts are evaluated. User source is passed as string data.
enum ArgumentModel {
  private static let supported: Set<String> = ["ts", "js", "jsx", "tsx", "cjs", "mjs", "py"]
  static func inspect(_ sources: [Source]) throws -> [Finding] {
    let files = sources.filter { supported.contains(($0.path as NSString).pathExtension.lowercased()) }
    guard !files.isEmpty else { return [] }
    let bundle = Bundle.main.url(forResource: "CodePerch_PerchCore", withExtension: "bundle")
      .flatMap { Bundle(url: $0) } ?? Bundle.module
    guard let context = JSContext() else { throw CocoaError(.executableLoad) }
    for name in ["pairs", "model", "engine"] {
      guard let url = bundle.url(forResource: name, withExtension: "js") else {
        throw CocoaError(.fileNoSuchFile)
      }
      context.evaluateScript(try String(contentsOf: url, encoding: .utf8))
      if context.exception != nil { throw CocoaError(.executableLoad) }
    }
    guard let predict = context.evaluateScript("PerchEngine.machine") else {
      throw CocoaError(.executableLoad)
    }
    var findings = [Finding]()
    for source in files {
      let ext = (source.path as NSString).pathExtension.lowercased()
      guard let rows = predict.call(withArguments: [source.lines, ext])?.toArray() as? [[String: Any]]
      else { throw CocoaError(.executableLoad) }
      for row in rows {
        guard let line = row["line"] as? Int, let title = row["title"] as? String,
          let reason = row["reason"] as? String, let action = row["action"] as? String,
          let fix = row["suggestion"] as? String, source.lines.indices.contains(line - 1)
        else { continue }
        findings.append(Finding(.issue, title, reason, action + " Try " + fix + ".",
                                source.path, line, classifier: true))
      }
    }
    return findings
  }
}
