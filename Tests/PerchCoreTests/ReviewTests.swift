import Foundation
import PerchCore

func expect(_ ok: @autoclosure () throws -> Bool, line: UInt = #line) rethrows {
  if try !ok() { fatalError("Check failed at line \(line)") }
}
func equal<T: Equatable>(_ a: T, _ b: T, line: UInt = #line) {
  if a != b { fatalError("Mismatch on line \(line): \(a) vs \(b)") }
}
func shouldFail<T>(_ value: @autoclosure () throws -> T, line: UInt = #line) {
  do {
    _ = try value()
    fatalError("Expected error on line \(line)")
  } catch {}
}

@main final class ReviewTests {
  var temporary = [URL]()
  static func main() throws {
    let t = ReviewTests()
    defer { for folder in t.temporary { try? FileManager.default.removeItem(at: folder) } }
    t.testLineNumbers()
    t.testPython()
    t.testStubAndPerformance()
    t.testNoNoiseOnOrdinaryCode()
    try t.testExclusions()
    try t.testRefreshAfterSave()
    t.testFocusAndBounds()
    try t.testAnchoringAndDuplicates()
    try t.testNoFiles()
    let lines = (1...7).map { "const value\($0) = calculate(\($0));" }.joined(separator: "\n")
    let dups = Scanner.duplicateBlocks([Source("a.ts", lines), Source("b.ts", "\n" + lines)])
    equal(dups.count, 1)
    equal(dups.first?.line, 2)
    try t.testClassifier()
    try t.testSharedEngine()
    try t.testLogicAndComplexity()
    try t.testAcrossFiles()
    try t.testScopesBindingAndIdentity()
    try t.testFeedback()
    try t.testWorkspaceIdentity()
    try t.testSemantics()
    print("18 local checks passed")
  }
  func testClassifier() throws {
    let root = try folder()
    try write("def render(red, blue):\n    return red + blue\nrender(blue, red)", "colors.py", root)
    try write("function move(start, end) {}\nmove(start, end)", "ok.js", root)
    let report = try Scanner.scan(root)
    equal(report.findings.count, 1)
    equal(report.findings.first?.line, 3)
    equal(report.findings.first?.fromClassifier, true)
  }
  func testSharedEngine() throws {
    let root = try folder()
    try write("def total(items)\n    return sum(items)", "broken.py", root)
    try write("import subprocess\nsubprocess.run(cmd, shell=True)", "run.py", root)
    try write(
      "class Box {\n  int area(int width, int height) {\n    return width * height;\n  }\n  int f() { return area(height, width); }\n}",
      "Box.java", root)
    try write("let first = items.sorted().first", "pick.swift", root)
    let report = try Scanner.scan(root)
    let syntax = report.findings.first { $0.path == "broken.py" }
    equal(syntax?.kind, .error)
    equal(syntax?.certainty, .confirmed)
    equal(syntax?.title, "Missing colon")
    equal(syntax?.kind.group, .issue)
    expect(report.findings.contains { $0.path == "run.py" && $0.kind == .security && !$0.why.isEmpty })
    expect(report.findings.contains { $0.path == "Box.java" && $0.line == 5 && $0.fromClassifier })
    expect(report.findings.contains { $0.path == "pick.swift" && $0.kind == .speed })
    // A second scan of unchanged files gives the same answer from the engine's cache.
    equal(try Scanner.scan(root).findings.map(\.id), report.findings.map(\.id))
  }
  func testLogicAndComplexity() throws {
    let root = try folder()
    try write("def pick(kind):\n    if kind == 'a' or 'b':\n        return 1\n    return 0", "pick.py", root)
    try write("def fib(n):\n    if n < 2:\n        return n\n    return fib(n - 1) + fib(n - 2)", "fib.py", root)
    let report = try Scanner.scan(root)
    let always = report.findings.first { $0.path == "pick.py" && $0.title == "Condition is always true" }
    equal(always?.kind, .logic)
    equal(always?.kind.group, .issue)
    equal(always?.line, 2)
    let growth = report.findings.first { $0.path == "fib.py" && $0.title == "Exponential recursion" }
    equal(growth?.kind, .complexity)
    equal(growth?.kind.group, .speed)
  }
  // 3.6: feedback runs the shared docs/feedback.js and keeps pinned findings in place.
  func testFeedback() throws {
    let dir = try folder()
    try write("import os\ndef f(xs):\n    if xs == None:\n        return sorted(xs)[0]\n    eval(xs)\n", "a.py", dir)
    let found = try Scanner.scan(dir).findings.filter { $0.path == "a.py" }
    let suite = "perch-checks-\(UUID().uuidString)"
    let defaults = try expectValue(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let fb = Feedback(defaults: defaults)
    let project = Feedback.folderID(dir, defaults: defaults)
    let before = fb.order(found, project: project).map(\.id)
    equal(before, found.map(\.id))
    let pinned = try expectValue(found.first { fb.pinned($0) })
    let free = found.filter { !fb.pinned($0) }
    expect(free.count >= 2)
    fb.record(free[0], .incorrect)
    equal(fb.verdict(free[0]), .incorrect)
    let after = fb.order(found, project: project)
    equal(after.last?.id, free[0].id)
    equal(after.firstIndex { $0.id == pinned.id }, found.firstIndex { $0.id == pinned.id })
    // Explanations come from positions: the marked one moved down, the pinned one has none.
    let why = fb.explain(base: found, ranked: after)
    expect(why[free[0].id]?.reason?.contains("lower") == true && why[pinned.id] == nil)
    // Hidden per project; pinned rules can't be hidden.
    fb.hideRule(free[1].rule, project: project)
    fb.hideRule(pinned.rule, project: project)
    let shown = fb.order(found, project: project).map(\.id)
    expect(!shown.contains(free[1].id) && shown.contains(pinned.id))
    equal(fb.order(found, project: "folder:other").count, found.count)
    // Session-scoped projects are never saved; folder projects are.
    let session = Feedback.sessionID()
    fb.hideRule(free[0].rule, project: session)
    equal(fb.hiddenRules(project: session), [free[0].rule])
    let reopened = Feedback(defaults: defaults)
    equal(reopened.hiddenRules(project: session), [])
    expect(reopened.hiddenRules(project: project).contains(free[1].rule))
    // Stored as rule names and verdicts, never code or paths; survives a restart; resets.
    let saved = defaults.string(forKey: "perch-feedback-v1") ?? ""
    expect(!saved.contains("a.py") && !saved.contains("sorted") && !saved.contains("eval(xs)") && !saved.contains(dir.path))
    equal(reopened.verdict(free[0]), .incorrect)
    fb.reset()
    equal(fb.order(found, project: project).map(\.id), before)
    expect(fb.isEmpty)
  }
  // 3.6: folder ids are private and collision-resistant.
  func testWorkspaceIdentity() throws {
    let suite = "perch-ids-\(UUID().uuidString)"
    let defaults = try expectValue(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let one = try folder().appendingPathComponent("src"), two = try folder().appendingPathComponent("src")
    for d in [one, two] { try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true) }
    let a = Feedback.folderID(one, defaults: defaults), b = Feedback.folderID(two, defaults: defaults)
    expect(a != b && a.hasPrefix("folder:") && !a.contains("src"))
    equal(Feedback.folderID(one, defaults: defaults), a)
    // A rename keeps the identity (volume and file identifier, not the path).
    let renamed = one.deletingLastPathComponent().appendingPathComponent("app")
    try FileManager.default.moveItem(at: one, to: renamed)
    equal(Feedback.folderID(renamed, defaults: defaults), a)
    // Another install (another salt) gives another id for the same folder.
    let otherSuite = "perch-ids-\(UUID().uuidString)"
    let other = try expectValue(UserDefaults(suiteName: otherSuite))
    defer { other.removePersistentDomain(forName: otherSuite) }
    expect(Feedback.folderID(renamed, defaults: other) != a)
    expect(Feedback.sessionID() != Feedback.sessionID())
  }
  func expectValue<T>(_ v: T?, line: UInt = #line) throws -> T {
    guard let v else { throw CocoaError(.featureUnsupported) }
    return v
  }
  func testScopesBindingAndIdentity() throws {
    let root = try folder()
    try write("def send(a, b):\n    return a + b\n\ndef invoke(send):\n    return send(2)\n\nsend(a=3)\n", "calls.py", root)
    try write("def first(values):\n    return sorted(values)[0]\n\ndef second(values):\n    return sorted(values)[0]\n", "twice.py", root)
    let report = try Scanner.scan(root)
    let calls = report.findings.filter { $0.path == "calls.py" && $0.title.contains("argument") }
    equal(calls.map(\.line), [7])
    equal(calls.first?.title, "Missing argument")
    // Across files: a parameter that shadows an imported function is not that function.
    let other = try folder()
    try write("def send(a, b):\n    return a + b\n", "helper.py", other)
    try write("from helper import send\n\ndef invoke(send):\n    return send(2)\n\nsend(1)\n", "main.py", other)
    let linked = try Scanner.scan(other).findings.filter { $0.path == "main.py" && $0.title.contains("argument") }
    equal(linked.map(\.line), [6])
    let sorts = report.findings.filter { $0.path == "twice.py" && $0.title == "Full sort for one item" }
    equal(sorts.count, 2)
    expect(Set(sorts.map(\.id)).count == 2)
    expect(Set(sorts.map(\.muteKey)).count == 2)
  }
  func testAcrossFiles() throws {
    let root = try folder()
    try write("", "pkg/__init__.py", root)
    try write("def area(width, height):\n    return width * height", "pkg/shapes.py", root)
    try write("from pkg.shapes import area, volume\nprint(area(1, 2, 3))", "main.py", root)
    let report = try Scanner.scan(root)
    let call = report.findings.first { $0.path == "main.py" && $0.title == "Too many arguments" }
    equal(call?.line, 2)
    equal(call?.certainty, .confirmed)
    expect(call?.reason.contains("pkg/shapes.py") == true)
    expect(report.findings.contains { $0.path == "main.py" && $0.line == 1 && $0.title == "Imported name not found" })
  }
  // 3.7: the syntax tree layer runs in JavaScriptCore too: TypeScript syntax, control flow,
  // and an async function's Promise used as a condition in another file.
  func testSemantics() throws {
    let root = try folder()
    try write("export async function isAdmin(id: string) {\n  return id === 'root'\n}\n", "src/auth.ts", root)
    try write("import {isAdmin} from './auth'\nexport function show(id: string) {\n  if (isAdmin(id)) return 'admin'\n  return 'user'\n}\n", "src/page.ts", root)
    try write("export function f(x: number {\n  return x\n}\n", "src/broken.ts", root)
    try write("export function g(x: number): number {\n  return x\n  console.log(x)\n}\n", "src/dead.ts", root)
    let report = try Scanner.scan(root)
    let rule = { (path: String, line: Int, title: String) in
      report.findings.contains { $0.path == path && $0.line == line && $0.title == title } }
    expect(rule("src/page.ts", 3, "Promise used as a condition"))
    expect(report.findings.contains { $0.path == "src/broken.ts" && $0.title == "Syntax error" && $0.reason.contains("TypeScript") })
    expect(report.findings.contains { $0.path == "src/dead.ts" && $0.line == 3 && $0.rule == "unreachable-code" })
    // 3.7.1: tsconfig path aliases are read from the folder, and the config is never reviewed as code.
    try write("{\n  // aliases\n  \"compilerOptions\": { \"paths\": { \"@/*\": [\"src/*\"] } }\n}\n", "tsconfig.json", root)
    try write("import {isAdmin} from '@/auth'\nexport function badge(id: string) {\n  const admin = isAdmin(id)\n  if (admin) return 'admin'\n  return 'user'\n}\n", "src/badge.ts", root)
    let aliased = try Scanner.scan(root)
    expect(aliased.findings.contains { $0.path == "src/badge.ts" && $0.line == 4 && $0.rule == "promise-misuse" })
    expect(!aliased.findings.contains { $0.path == "tsconfig.json" })
  }
  func folder() throws -> URL {
    let d = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
    temporary.append(d)
    return d
  }
  func write(_ text: String, _ name: String, _ dir: URL) throws {
    let p = dir.appendingPathComponent(name)
    try FileManager.default.createDirectory(
      at: p.deletingLastPathComponent(), withIntermediateDirectories: true)
    try text.write(to: p, atomically: true, encoding: .utf8)
  }
  func testLineNumbers() {
    let f = Scanner.inspect(
      Source("view.tsx", "// catch {}\r\ntry {} catch (e) {\r\n}\r\n<p key={index}>A</p>"))
    equal(f.map(\.line), [2, 4])
  }
  func testPython() {
    let f = Scanner.inspect(
      Source("items.py", "def f(b=[]):\n    return sorted(b)[0]\nexcept Exception:\n    pass"))
    equal(f.map(\.kind), [.issue, .speed, .issue])
  }
  func testStubAndPerformance() {
    let f = Scanner.inspect(
      Source("app.ts", "throw new Error(\"Not implemented\");\nitems.sort((a,b)=>a-b)[0]"))
    equal(f.map(\.kind), [.cleanup, .speed])
  }
  func testNoNoiseOnOrdinaryCode() {
    expect(
      Scanner.inspect(
        Source(
          "real.ts",
          "const sorted = x.sort();\ntry { start() } catch (e) { show(e) }\n// throw new Error(\"Not implemented\")"
        )
      ).isEmpty)
  }
  func testExclusions() throws {
    let d = try folder()
    for path in [
      "real.js", "secret.ts", "vendor/lib.rs", "node_modules/lib.ts", ".env.py", "src/omit/file.py",
      "keep/private.py", "photo.png",
    ] {
      try write("hello", path, d)
    }
    try write("src/omit/\nkeep/private.py\n", ".perchignore", d)
    try write("const apiKey = 'dummy';", "key.ts", d)
    try write(String(repeating: "x", count: 130000), "big.ts", d)
    try FileManager.default.createSymbolicLink(
      at: d.appendingPathComponent("other.ts"),
      withDestinationURL: d.appendingPathComponent("real.js"))
    equal(try Scanner.scan(d).sources.map(\.path), ["real.js"])
  }
  func testRefreshAfterSave() throws {
    let d = try folder()
    try write("x = min(data)", "x.py", d)
    let a = try Scanner.scan(d)
    try write("x = sorted(data)[0]", "x.py", d)
    let b = try Scanner.scan(d)
    expect(a.sources != b.sources)
    equal(b.findings.first?.line, 1)
    equal(try String(contentsOf: d.appendingPathComponent("x.py")), "x = sorted(data)[0]")
  }
  func testFocusAndBounds() {
    let src = (0...9).map {
      Source("File\($0).swift", String(repeating: "let first = x.sorted().first\n", count: 170))
    }
    let finding = Finding(.speed, "Sort", "", "", "File9.swift", 143)
    let e = Intelligence.context(src, focus: finding)
    equal(e.first?.source.path, "File9.swift")
    expect(e.first!.text.contains("143 | let"))
    expect(e.count <= 6)
    expect(e.map { $0.text.utf8.count }.reduce(0, +) <= 9000)
  }
  func testAnchoringAndDuplicates() throws {
    let context = Intelligence.context([Source("real.py", "x = 3\nprint(x)")])
    let row =
      #"{"file":1,"line":2,"kind":"issue","quote":"print(x)","title":"Review","reason":"check","action":"verify"}"#
    let rows = [
      row, row, row.replacingOccurrences(of: "print(x)", with: "print(y)"),
      row.replacingOccurrences(of: ":2", with: ":5"),
      row.replacingOccurrences(of: ":1", with: ":4"),
    ]
    let items = try Intelligence.validated(
      "{\"findings\":[" + rows.joined(separator: ",") + "]}", excerpts: context)
    equal(items.count, 1)
    equal(items.first?.line, 2)
    equal(items.first?.path, "real.py")
    shouldFail(try Intelligence.validated("not JSON", excerpts: context))
  }
  func testNoFiles() throws {
    try expect(try Scanner.scan(folder()).sources.isEmpty)
    shouldFail(try Scanner.scan(URL(fileURLWithPath: "/missing-folder-" + UUID().uuidString)))
  }
}
