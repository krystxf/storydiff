// swift-tools-version: 6.0
// The Storydiff Swift package for SwiftUI apps. It lives in actions/ios/, but Swift Package Manager only
// reads a manifest at the repository root, so it's declared here.
import PackageDescription

let package = Package(
    name: "Storydiff",
    platforms: [.iOS(.v17)],
    products: [
        .library(name: "Storydiff", targets: ["Storydiff"]),
    ],
    targets: [
        .target(name: "Storydiff", path: "actions/ios/Sources/Storydiff"),
        .testTarget(name: "StorydiffTests", dependencies: ["Storydiff"], path: "actions/ios/Tests/StorydiffTests"),
    ]
)
