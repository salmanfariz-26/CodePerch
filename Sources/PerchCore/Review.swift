import Foundation

public enum Kind: String, CaseIterable, Codable, Sendable {
  case error, security, logic, issue, speed, complexity, cleanup, idea
  public var name: String {
    switch self {
    case .error: "Error"
    case .security: "Security"
    case .logic: "Logic"
    case .issue: "Bug risk"
    case .speed: "Performance"
    case .complexity: "Complexity"
    case .cleanup: "Cleanup"
    case .idea: "Feature"
    }
  }
  /// The filter chip a kind belongs to: errors, security and logic notes sit with
  /// bugs, and complexity (branching, nesting, growth of nested loops) with speed.
  public var group: Kind {
    switch self {
    case .error, .security, .logic: .issue
    case .complexity: .speed
    default: self
    }
  }
  init(engine name: String?) {
    self = Kind.allCases.first { $0.name == name } ?? .issue
  }
}

/// How sure a finding is. Confirmed: a parser or an exact rule proves it.
/// Likely: a pattern that is usually wrong. Possible: worth a look, often fine.
public enum Certainty: String, Codable, Sendable {
  case confirmed, likely, possible
  public var name: String { rawValue.prefix(1).uppercased() + rawValue.dropFirst() }
}

public struct Source: Equatable, Sendable {
  public let path: String
  public let lines: [String]
  public init(_ path: String, _ text: String) {
    self.path = path
    lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
  }
}
public struct Finding: Identifiable, Equatable, Sendable {
  public let kind: Kind
  public let title, reason, action, path: String
  public let line: Int
  public let fromModel: Bool
  public let fromClassifier: Bool
  public let certainty: Certainty
  public let why: String
  /// Unique within one review; used to select a finding.
  public var id: String { identity.isEmpty ? "\(path):\(line):\(kind.rawValue):\(title)" : identity }
  /// Used to remember a dismissal. From the shared engine it leaves out the line
  /// number, so edits elsewhere in the file keep the dismissal.
  public var muteKey: String { fingerprint.isEmpty ? id : fingerprint }
  public let identity: String
  public let fingerprint: String
  /// The rule that raised it and its severity (low, medium, high), for feedback ranking.
  public let rule: String
  public let severity: String
  public init(
    _ kind: Kind, _ title: String, _ reason: String, _ action: String, _ path: String, _ line: Int,
    ai: Bool = false, classifier: Bool = false, certainty: Certainty = .likely, why: String = "",
    identity: String = "", fingerprint: String = "", rule: String = "", severity: String = ""
  ) {
    self.rule = rule.isEmpty ? title : rule
    self.severity = severity
    self.identity = identity
    self.fingerprint = fingerprint
    self.certainty = certainty
    self.why = why
    self.kind = kind
    self.title = title
    self.reason = reason
    self.action = action
    self.path = path
    self.line = line
    self.fromModel = ai
    self.fromClassifier = classifier
  }
}
public struct Report: Sendable {
  public var sources: [Source] = []
  public var findings: [Finding] = []
  public var excluded = 0
  public var limited = false
  public init() {}
}

public enum Scanner {
  static let supported = Set(
    "swift ts tsx js jsx py mjs cjs java kt go rb rs c cpp h cs".split(separator: " ").map(
      String.init))
  static let omit = Set(
    "venv env vendor dist build node_modules target deriveddata pods out coverage generated __pycache__ checkpoints"
      .split(separator: " ").map(String.init))
  static let sensitive = try! NSRegularExpression(
    pattern:
      #"(?i)(?:\b(?:api[_-]?key|access[_-]?token|password|passwd|secret|authorization|private[_-]?key)\b.{0,10}[:=]|-----BEGIN .{0,20}PRIVATE KEY|gh[pousr]_[\w]{16}|sk-[a-zA-Z0-9_-]{18}|AKIA[A-Z0-9]{16})"#
  )
  static func marked(_ text: String) -> Bool {
    sensitive.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
  }

  // Extra project-local excludes. Exact relative paths or directory prefixes only.
  static func ignores(_ root: URL) -> [String] {
    let file = root.appendingPathComponent(".perchignore")
    guard
      let info = try? file.resourceValues(forKeys: [
        .isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey,
      ]),
      info.isRegularFile == true, info.isSymbolicLink != true, (info.fileSize ?? 0) < 16384,
      let text = try? String(contentsOf: file, encoding: .utf8)
    else { return [] }
    return text.components(separatedBy: .newlines).map {
      $0.trimmingCharacters(in: .whitespaces).trimmingCharacters(
        in: CharacterSet(charactersIn: "/"))
    }.filter { !$0.isEmpty && !$0.hasPrefix("#") }
  }

  public static func scan(_ folder: URL) throws -> Report {
    let root = folder.standardizedFileURL.resolvingSymlinksInPath()
    let fm = FileManager.default
    var isDir: ObjCBool = false
    guard fm.fileExists(atPath: root.path, isDirectory: &isDir), isDir.boolValue,
      fm.isReadableFile(atPath: root.path)
    else { throw CocoaError(.fileReadNoPermission) }
    let skip = ignores(root)
    let keys: Set<URLResourceKey> = [
      .fileSizeKey, .isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey,
    ]
    var result = Report()
    var size = 0
    var visited = 0
    guard
      let walk = fm.enumerator(
        at: root, includingPropertiesForKeys: Array(keys),
        options: [.skipsHiddenFiles, .skipsPackageDescendants],
        errorHandler: { _, _ in
          result.excluded += 1
          return true
        })
    else { throw CocoaError(.fileReadUnknown) }
    for case let file as URL in walk {
      visited += 1
      if visited > 12000 || result.sources.count >= 400 || size >= 4_000_000 {
        result.limited = true
        break
      }
      let resolved = file.resolvingSymlinksInPath()
      let prefix = root.path == "/" ? "/" : root.path + "/"
      guard resolved.path.hasPrefix(prefix) else {
        walk.skipDescendants()
        result.excluded += 1
        continue
      }
      let path = String(resolved.path.dropFirst(prefix.count))
      let name = file.lastPathComponent.lowercased()
      guard let info = try? file.resourceValues(forKeys: keys), info.isSymbolicLink != true,
        !skip.contains(where: { path == $0 || path.hasPrefix($0 + "/") }),
        !omit.contains(name),
        ![
          "credential", "secret", "password", "private_key", "token.", "config.local", "min.js",
          "bundle.js",
        ].contains(where: name.contains)
      else {
        walk.skipDescendants()
        result.excluded += 1
        continue
      }
      guard info.isRegularFile == true,
        supported.contains(file.pathExtension.lowercased()) || SharedEngine.isProjectConfig(path)
      else {
        continue
      }
      guard (info.fileSize ?? Int.max) <= 128_000,

        let data = try? Data(contentsOf: file), data.count <= 128_000, !data.contains(0),
        let text = String(data: data, encoding: .utf8), !marked(text)
      else {
        result.excluded += 1
        continue
      }
      let source = Source(path, text)
      guard !source.lines.contains(where: { $0.utf8.count > 1800 }) else {
        result.excluded += 1
        continue
      }
      result.sources.append(source)
      size += data.count
    }
    result.sources.sort { $0.path < $1.path }
    // JS, TS, Python and Java go through the shared engine; the Swift rules
    // below cover the other languages, so no file is checked twice.
    let others = result.sources.filter { !SharedEngine.handles($0.path) }
    result.findings = try SharedEngine.review(result.sources)
    result.findings += others.flatMap(inspect) + duplicateBlocks(others)
    return result
  }

  // Flag repeated, nontrivial runs once per pair of files. Hash collisions are
  // checked against the original lines before a match is emitted.
  public static func duplicateBlocks(_ sources: [Source]) -> [Finding] {
    var first = [Int: (Int, Int)]()
    var found = [Finding]()
    let width = 6
    for (index, src) in sources.enumerated() where src.lines.count >= width {
      let clean = src.lines.map { $0.trimmingCharacters(in: .whitespaces) }
      let hashes = clean.map { $0.hashValue }
      var reported = Set<Int>()
      for line in 0...(clean.count - width) {
        let range = line..<(line + width)
        guard clean[line].count > 5, !clean[line].hasPrefix("//"), !clean[line].hasPrefix("#")
        else { continue }
        var hash = Hasher()
        for h in hashes[range] { hash.combine(h) }
        let key = hash.finalize()
        guard let (other, offset) = first[key] else {
          first[key] = (index, line)
          continue
        }
        guard other != index, !reported.contains(other),
          clean[range].filter({ $0.count > 10 }).count >= 4,
          clean[range].elementsEqual(
            sources[other].lines[offset..<(offset + width)].map {
              $0.trimmingCharacters(in: .whitespaces)
            })
        else { continue }
        reported.insert(other)
        let reason =
          "Six lines also appear in \(sources[other].path) at line \(offset+1). Similar blocks can drift when only one is updated."
        found.append(
          Finding(
            .cleanup, "Repeated block across files", reason,
            "Compare both callers. If they share a responsibility, extract a helper and test both paths.",
            src.path, line + 1))
        if found.count == 20 { return found }
      }
    }
    return found
  }

  struct Rule {
    let types: Set<String>, expression: NSRegularExpression, kind: Kind, title: String,
      reason: String, action: String
    init(
      _ types: String, _ pattern: String, _ kind: Kind, _ title: String, _ reason: String,
      _ action: String
    ) {
      self.types = Set(types.split(separator: " ").map(String.init))
      expression = try! NSRegularExpression(pattern: pattern)
      self.kind = kind
      self.title = title
      self.reason = reason
      self.action = action
    }
  }
  static let rules: [Rule] = [
    Rule(
      "js jsx ts tsx mjs cjs java kt swift cs", #"\bcatch(?:\s*\([^)]*\))?\s*\{\s*\}"#, .issue,
      "Error discarded silently",
      "An empty catch hides failed work. The caller may treat a fallback as a successful result.",
      "Handle the expected failure explicitly. Surface a recoverable state and add a test for invalid input."
    ),
    Rule(
      "py", #"^\s*except(?:\s+\w+(?:\s+as\s+\w+)?)?\s*:\s*pass\b"#, .issue, "Exception discarded",
      "The exception disappears without any signal to the caller.",
      "Catch the specific expected exception and handle it or propagate it."),
    Rule(
      "js jsx ts tsx mjs cjs", #"\.sort\([^;]*\)\s*\[\s*0\s*\]"#, .speed, "Full sort for one item",
      "Sorting the whole array changes its order and does more work than a single scan for an extremum.",
      "If only the first result matters, use a linear scan with the same comparator. Preserve empty input and tie behavior."
    ),
    Rule(
      "py", #"\bsorted\([^;\n]*\)\s*\[\s*(0|-1)\s*\]"#, .speed, "Full sort for one item",
      "A complete sorted list is created to read one extreme value.",
      "Consider min or max. Preserve the key, reverse order, ties and behavior on empty input."),
    Rule(
      "swift", #"\.sorted\(\)\.(first|last)\b"#, .speed, "Full sort for one item",
      "Ordering the entire collection is unnecessary for a single extreme value.",
      "Use min() for first or max() for last. Both return nil for an empty collection."),
    Rule(
      "js jsx ts tsx mjs cjs py swift java kt rs",
      #"(?i)^\s*(?:throw\s+(?:new\s+)?(?:Error|Exception)\(\s*['"](?:not implemented|todo)|raise\s+NotImplementedError|(?:fatalError|TODO|todo!|unimplemented!)\(\s*['"]?(?:not implemented|todo|\)))"#,
      .cleanup, "Unfinished implementation",
      "This path signals an unfinished operation at runtime.",
      "Implement the operation or hide its entry point until it is ready. Test the caller too."),
    Rule(
      "jsx tsx", #"\bkey\s*=\s*\{\s*(?:idx|index|i)\s*\}"#, .issue, "Unstable list identity",
      "A position key can transfer component state to the wrong row when the list changes order.",
      "Use a stable item ID if rows can move, be removed or be inserted."),
    Rule(
      "py", #"^\s*(?:async\s+)?def\s+.*\w+\s*=\s*(?:\[\]|\{\}|set\(\))\s*[,)]"#, .issue,
      "Shared mutable default", "Python reuses the same default object across calls.",
      "Default to None and construct the container inside the function. Test two successive calls."),
    Rule(
      "js jsx ts tsx mjs cjs",
      #"^\s*(?:export\s+)?(?:const|let|var)\s+(?:mock|dummy|placeholder|fake)[A-Z_]\w*\s*="#,
      .cleanup, "Possible placeholder data",
      "A fixture-like variable appears in this source file. Verify whether it reaches the real UI.",
      "Keep intentional examples in fixtures. Connect live views to their data source and test an empty state."
    ),
  ]
  public static func inspect(_ source: Source) -> [Finding] {
    var found = [Finding]()
    let ext = (source.path as NSString).pathExtension.lowercased()
    let applicable = rules.filter { $0.types.contains(ext) }
    for (i, line) in source.lines.enumerated() {
      let trimmed = line.trimmingCharacters(in: .whitespaces)
      if trimmed.isEmpty || ["//", "#", "/*", "*"].contains(where: trimmed.hasPrefix) { continue }
      var probe = line
      if i + 1 < source.lines.count && (trimmed.hasSuffix("{") || trimmed.hasSuffix(":")) {
        probe += " " + source.lines[i + 1].trimmingCharacters(in: .whitespaces)
      }
      for r in applicable
      where r.expression.firstMatch(in: probe, range: NSRange(probe.startIndex..., in: probe))
        != nil
      {
        if r.title == "Possible placeholder data" && source.path.lowercased().contains("test") {
          continue
        }
        if r.kind == .speed && !trimmed.contains("sort") { continue }
        if r.title == "Unstable list identity" && !trimmed.contains("key") { continue }
        if r.title == "Error discarded silently" && !trimmed.contains("catch") { continue }
        found.append(Finding(r.kind, r.title, r.reason, r.action, source.path, i + 1))
      }
      if found.count >= 25 { break }
    }
    return found
  }
}
