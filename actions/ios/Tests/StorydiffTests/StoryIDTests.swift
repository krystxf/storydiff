import XCTest
@testable import Storydiff

final class StoryIDTests: XCTestCase {
    func testSlugFollowsStorybook() {
        XCTAssertEqual(StoryID.slug("Components/HintRow"), "components-hintrow")
        XCTAssertEqual(StoryID.slug("Components/UI/Collapsible"), "components-ui-collapsible")
        XCTAssertEqual(StoryID.slug("Small bold"), "small-bold")
        XCTAssertEqual(StoryID.slug("  --Hello,   World!-- "), "hello-world")
        XCTAssertEqual(StoryID.slug("Crème brûlée 2"), "cr-me-br-l-e-2")
        XCTAssertEqual(StoryID.slug("!!!"), "")
    }

    func testIDJoinsTitleAndName() {
        XCTAssertEqual(StoryID.make(title: "Components/HintRow", name: "Custom content"),
                       "components-hintrow--custom-content")
    }

    func testSafeFileName() {
        XCTAssertEqual(StoryID.safe("components-hintrow--default"), "components-hintrow--default")
        XCTAssertEqual(StoryID.safe("a/b c:d.e_f"), "a-b-c-d.e_f")
    }

    func testConfigurationDefaults() throws {
        let configuration = try CaptureConfiguration(environment: ["STORYDIFF_OUTPUT_DIR": "/tmp/out"])
        XCTAssertEqual(configuration.outputDirectory.path, "/tmp/out")
        XCTAssertEqual(configuration.themes, [.light, .dark])
        XCTAssertTrue(configuration.isIgnored("Button / all variants"))
        XCTAssertFalse(configuration.isIgnored("Small Variants"))
        XCTAssertFalse(configuration.isIgnored("Default"))
    }

    func testConfigurationFromEnvironment() throws {
        let configuration = try CaptureConfiguration(environment: [
            "STORYDIFF_OUTPUT_DIR": "/tmp/out",
            "STORYDIFF_THEMES": " dark , light,dark",
            "STORYDIFF_IGNORE_STORY_NAMES": "Playground, , Long",
        ])
        XCTAssertEqual(configuration.themes, [.dark, .light])
        XCTAssertTrue(configuration.isIgnored("long title"))
        XCTAssertTrue(configuration.isIgnored("PLAYGROUND"))
        XCTAssertFalse(configuration.isIgnored("All Variants"))
        XCTAssertThrowsError(try CaptureConfiguration(environment: ["STORYDIFF_THEMES": "sepia"]))
    }

    func testManifestJSON() {
        let json = ManifestEntry.json([
            ManifestEntry(id: "a--b", title: "A/B", name: "B \"q\"", theme: "light", file: "a--b__light.png"),
            ManifestEntry(id: "a--c", title: "A/B", name: "C", theme: "dark", file: nil, error: "boom"),
        ])
        XCTAssertEqual(json, """
            [
              {
                "id": "a--b",
                "title": "A/B",
                "name": "B \\"q\\"",
                "platform": "ios",
                "theme": "light",
                "file": "a--b__light.png"
              },
              {
                "id": "a--c",
                "title": "A/B",
                "name": "C",
                "platform": "ios",
                "theme": "dark",
                "file": null,
                "error": "boom"
              }
            ]

            """)
        XCTAssertEqual(ManifestEntry.json([]), "[]\n")
    }
}
