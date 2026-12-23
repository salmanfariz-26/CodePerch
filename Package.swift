// swift-tools-version: 5.9
import PackageDescription

let package = Package(
  name: "CodePerch", platforms: [.macOS(.v14)],
  products: [.executable(name: "CodePerch", targets: ["CodePerch"])],
  targets: [
    .target(name: "PerchCore"),
    .executableTarget(name: "CodePerch", dependencies: ["PerchCore"]),
    .executableTarget(
      name: "PerchChecks", dependencies: ["PerchCore"], path: "Tests/PerchCoreTests"),
  ]
)
