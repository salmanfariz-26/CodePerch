// swift-tools-version: 5.9
import PackageDescription
import Foundation

let package = Package(
  name: "CodePerch", platforms: [.macOS(.v14)],
  products: [.executable(name: "CodePerch", targets: ["CodePerch"])],
  targets: [
    .target(
      name: "PerchCore", path: ".",
      exclude: ["Sources/CodePerch", "Demo", "Tests", "scripts", "media", "ml", "tests-web",
                "README.md", "Start.command", "docs/app.js", "docs/demo.js", "docs/index.html",
                "docs/style.css", "docs/scope.js", "docs/reviewer.js", "docs/mark.svg",
                "docs/vendor/acorn-LICENSE.txt", "docs/vendor/babel-parser-LICENSE.txt",
                "docs/ARCHITECTURE.md", "CHANGELOG.md"]
        + (FileManager.default.fileExists(atPath: "dist") ? ["dist"] : []),
      sources: ["Sources/PerchCore"],
      resources: [.copy("docs/pairs.js"), .copy("docs/model.js"), .copy("docs/engine.js"),
                  .copy("docs/vendor/acorn.js"), .copy("docs/structure.js"), .copy("docs/project.js"),
                  .copy("docs/feedback.js"), .copy("docs/vendor/babel-parser.js"), .copy("docs/semantic.js")]),
    .executableTarget(name: "CodePerch", dependencies: ["PerchCore"]),
    .executableTarget(
      name: "PerchChecks", dependencies: ["PerchCore"], path: "Tests/PerchCoreTests"),
  ]
)
