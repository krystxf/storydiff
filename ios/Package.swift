// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Storydiff",
    platforms: [.iOS(.v17)],
    products: [
        .library(name: "Storydiff", targets: ["Storydiff"]),
    ],
    targets: [
        .target(name: "Storydiff"),
        .testTarget(name: "StorydiffTests", dependencies: ["Storydiff"]),
    ]
)
