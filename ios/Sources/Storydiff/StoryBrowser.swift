import SwiftUI

/// An on-device story browser, like on-device Storybook: every discovered story grouped by
/// title, each opening in its layout, with a light/dark switch.
///
/// ```swift
/// #if DEBUG
/// .sheet(isPresented: $showStories) { StoryBrowser() }
/// #endif
/// ```
@MainActor
public struct StoryBrowser: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.isPresented) private var isPresented
    @Environment(\.dismiss) private var dismiss
    @State private var forcedScheme: ColorScheme?

    public init() {}

    public var body: some View {
        let groups = StoryBrowserGroup.all()
        NavigationStack {
            List {
                ForEach(groups, id: \.title) { group in
                    Section(group.title) {
                        ForEach(group.entries, id: \.index) { entry in
                            NavigationLink(entry.name) {
                                StoryPreview(entry: entry)
                            }
                        }
                    }
                }
            }
            .overlay {
                if groups.isEmpty {
                    ContentUnavailableView(
                        "No stories",
                        systemImage: "rectangle.stack",
                        description: Text("Subclass StoryCollection to add stories.")
                    )
                }
            }
            .navigationTitle("Stories")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if isPresented {
                        Button("Done") { dismiss() }
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    themeToggle
                }
            }
        }
        .preferredColorScheme(forcedScheme)
    }

    private var themeToggle: some View {
        let isDark = (forcedScheme ?? colorScheme) == .dark
        return Button {
            forcedScheme = isDark ? .light : .dark
        } label: {
            Label(isDark ? "Light" : "Dark", systemImage: isDark ? "sun.max" : "moon")
        }
        .accessibilityLabel(isDark ? "Switch to light" : "Switch to dark")
    }
}

private struct StoryBrowserGroup {
    let title: String
    let entries: [StoryEntry]

    @MainActor
    static func all() -> [StoryBrowserGroup] {
        var groups: [StoryBrowserGroup] = []
        for entry in StoryCatalog.entries() {
            if let last = groups.last, last.title == entry.title {
                groups[groups.count - 1] = StoryBrowserGroup(title: last.title, entries: last.entries + [entry])
            } else {
                groups.append(StoryBrowserGroup(title: entry.title, entries: [entry]))
            }
        }
        return groups
    }
}

private struct StoryPreview: View {
    let entry: StoryEntry

    var body: some View {
        Group {
            if entry.story.layout == .fullscreen {
                StoryCanvas(story: entry.story)
            } else {
                ScrollView {
                    StoryCanvas(story: entry.story)
                }
            }
        }
        .background(Color(uiColor: .systemBackground))
        .navigationTitle(entry.name)
        .navigationBarTitleDisplayMode(.inline)
    }
}
