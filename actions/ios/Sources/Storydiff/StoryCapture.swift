import SwiftUI
import UIKit

/// Renders every story to a PNG per theme, for visual-regression diffs.
///
/// Call it from a unit test hosted by the app (so the app's window scene exists):
///
/// ```swift
/// final class StorydiffTests: XCTestCase {
///     @MainActor func testStories() throws { try StoryCapture.run() }
/// }
/// ```
///
/// Environment (pass it to `xcodebuild test` with a `TEST_RUNNER_` prefix):
/// - `STORYDIFF_OUTPUT_DIR`: where the PNGs and `manifest.json` go. Unset: a new temporary
///   folder, whose path is printed.
/// - `STORYDIFF_THEMES`: comma-separated `light` / `dark` (default `light,dark`).
/// - `STORYDIFF_IGNORE_STORY_NAMES`: comma-separated, case-insensitive parts of story names to
///   skip, each from the start of the name or after a space (default `All Variants`).
@available(iOSApplicationExtension, unavailable)
@MainActor
public enum StoryCapture {
    /// Captures every story in every theme into the output folder and writes `manifest.json`.
    ///
    /// Throws when the configuration is invalid, when two stories share an id, or (after writing
    /// the manifest) when any story failed to render.
    public static func run() throws {
        let configuration = try CaptureConfiguration(environment: ProcessInfo.processInfo.environment)
        let all = StoryCatalog.entries()

        if all.isEmpty {
            let foreign = StoryCatalog.discoverCollections().foreignCollections
            if !foreign.isEmpty {
                throw StorydiffError("""
                    Found StoryCollection subclasses (\(foreign.sorted().joined(separator: ", "))) of another \
                    copy of Storydiff: it is loaded twice, in the app and in the test bundle. Link Storydiff \
                    only into the app target and let the hosted test target import it.
                    """)
            }
        }

        let duplicates = Dictionary(grouping: all, by: \.id).filter { $0.value.count > 1 }
        if !duplicates.isEmpty {
            let lines = duplicates.keys.sorted().map { id in
                let stories = duplicates[id]!.map { "\"\($0.title)\" / \"\($0.name)\"" }
                return "  \(id): \(stories.joined(separator: ", "))"
            }
            throw StorydiffError("Duplicate story ids. An id keeps only the letters a-z and the digits of the title "
                + "and the name. Rename the stories so that each id is unique:\n"
                + lines.joined(separator: "\n"))
        }

        let entries = all
            .filter { entry in !configuration.isIgnored(entry.name) }
            .sorted { $0.id < $1.id }

        let directory = configuration.outputDirectory
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let themeList = configuration.themes.map(\.rawValue).joined(separator: ",")
        print("Storydiff: capturing \(entries.count) stories (\(all.count - entries.count) ignored) "
            + "in \(themeList) into \(directory.path)")

        let renderer = try StoryRenderer(scene: windowScene())
        let animationsWereEnabled = UIView.areAnimationsEnabled
        UIView.setAnimationsEnabled(false)
        defer { UIView.setAnimationsEnabled(animationsWereEnabled) }

        var manifest: [ManifestEntry] = []
        var failures: [String] = []
        for entry in entries {
            for theme in configuration.themes {
                let file = StoryID.safe(entry.id) + "__" + theme.rawValue + ".png"
                var record = ManifestEntry(id: entry.id, title: entry.title, name: entry.name, theme: theme.rawValue)
                do {
                    let png = try renderer.render(entry.story, theme: theme)
                    try png.write(to: directory.appendingPathComponent(file), options: .atomic)
                    record.file = file
                    print("Storydiff: \(entry.id) [\(theme.rawValue)] -> \(file)")
                } catch {
                    record.error = String(describing: error)
                    failures.append("\(entry.id) [\(theme.rawValue)]: \(error)")
                    print("Storydiff: \(entry.id) [\(theme.rawValue)] FAILED: \(error)")
                }
                manifest.append(record)
            }
        }

        let manifestURL = directory.appendingPathComponent("manifest.json")
        try Data(ManifestEntry.json(manifest).utf8).write(to: manifestURL, options: .atomic)
        print("Storydiff: wrote \(manifest.count - failures.count) screenshots and \(manifestURL.path)")

        if !failures.isEmpty {
            throw StorydiffError("\(failures.count) of \(manifest.count) story captures failed:\n"
                + failures.map { "  " + $0 }.joined(separator: "\n"))
        }
    }

    /// The host app's window scene. Waits a little for it, since a test can start before the
    /// app connected its scene.
    private static func windowScene() throws -> UIWindowScene {
        // Without a host app the test runs in xctest itself, where UIApplication.shared is nil.
        guard Bundle.main.bundleURL.pathExtension == "app" else {
            throw StorydiffError("""
                There is no app to render in: StoryCapture.run() must run in a unit test target hosted \
                by the app (Host Application, i.e. TEST_HOST, set to the app).
                """)
        }
        let application = UIApplication.shared
        let deadline = Date(timeIntervalSinceNow: 30)
        while true {
            let scenes = application.connectedScenes.compactMap { $0 as? UIWindowScene }
            if let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first {
                return scene
            }
            if Date() > deadline {
                throw StorydiffError("The host app has no window scene: StoryCapture needs one to render stories in.")
            }
            RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.1))
        }
    }
}

struct StorydiffError: Error, CustomStringConvertible, LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var description: String { message }
    var errorDescription: String? { message }
}

enum StoryTheme: String, CaseIterable {
    case light, dark

    var userInterfaceStyle: UIUserInterfaceStyle {
        switch self {
        case .light: .light
        case .dark: .dark
        }
    }
}

struct CaptureConfiguration {
    var outputDirectory: URL
    var themes: [StoryTheme]
    var ignoredNames: [String]

    init(environment: [String: String]) throws {
        if let path = environment["STORYDIFF_OUTPUT_DIR"]?.trimmingCharacters(in: .whitespaces), !path.isEmpty {
            outputDirectory = URL(fileURLWithPath: path, isDirectory: true)
        } else {
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.dateFormat = "yyyyMMdd-HHmmss"
            outputDirectory = FileManager.default.temporaryDirectory
                .appendingPathComponent("storydiff-" + formatter.string(from: Date()), isDirectory: true)
            print("Storydiff: STORYDIFF_OUTPUT_DIR is not set; writing to \(outputDirectory.path)")
        }

        let themeNames = Self.list(environment["STORYDIFF_THEMES"] ?? "").map { $0.lowercased() }
        var themes: [StoryTheme] = []
        for name in themeNames.isEmpty ? ["light", "dark"] : themeNames {
            guard let theme = StoryTheme(rawValue: name) else {
                throw StorydiffError("Unsupported theme \"\(name)\" in STORYDIFF_THEMES: use light and/or dark.")
            }
            if !themes.contains(theme) { themes.append(theme) }
        }
        self.themes = themes

        ignoredNames = Self.list(environment["STORYDIFF_IGNORE_STORY_NAMES"] ?? "All Variants").map { $0.lowercased() }
    }

    func isIgnored(_ storyName: String) -> Bool {
        let name = " " + storyName.lowercased()
        return ignoredNames.contains { name.contains(" " + $0) }
    }

    private static func list(_ value: String) -> [String] {
        value.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }
}

struct ManifestEntry {
    let id: String
    let title: String
    let name: String
    let theme: String
    var file: String?
    var error: String?

    /// The manifest as pretty-printed JSON (two-space indent, like `JSON.stringify(m, null, 2)`),
    /// with the keys in a fixed order.
    static func json(_ entries: [ManifestEntry]) -> String {
        if entries.isEmpty { return "[]\n" }
        let objects = entries.map { entry in
            var fields: [(String, String)] = [
                ("id", quote(entry.id)),
                ("title", quote(entry.title)),
                ("name", quote(entry.name)),
                ("platform", quote("ios")),
                ("theme", quote(entry.theme)),
                ("file", entry.file.map(quote) ?? "null"),
            ]
            if let error = entry.error { fields.append(("error", quote(error))) }
            return "  {\n" + fields.map { "    \(quote($0.0)): \($0.1)" }.joined(separator: ",\n") + "\n  }"
        }
        return "[\n" + objects.joined(separator: ",\n") + "\n]\n"
    }

    private static func quote(_ string: String) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        guard let data = try? encoder.encode(string), let json = String(data: data, encoding: .utf8) else {
            return "\"\""
        }
        return json
    }
}
