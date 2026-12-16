import SwiftUI

/// How a story is laid out, like Storybook's `layout` parameter.
public enum StoryLayout: Sendable, Hashable {
    /// 16 pt padding around the content, which sits at the top leading corner. Captured at the
    /// device's screen width, with the height that fits the content and no safe-area insets.
    case padded
    /// Like `padded`, with the content centered horizontally.
    case centered
    /// The content fills the device's screen and keeps its safe-area insets.
    case fullscreen
}

/// One rendered state of a component: a name, a layout and the view to render.
///
/// ```swift
/// Story("Default") { HintRow() }
/// Story("Screen", layout: .fullscreen) { HomeScreen() }
/// ```
public struct Story {
    /// The story's display name. Its id is `slug(title) + "--" + slug(name)`, as in Storybook.
    public let name: String
    public let layout: StoryLayout
    let makeContent: @MainActor () -> AnyView

    public init<Content: View>(
        _ name: String,
        layout: StoryLayout = .padded,
        @ViewBuilder content: @escaping @MainActor () -> Content
    ) {
        self.name = name
        self.layout = layout
        self.makeContent = { AnyView(content()) }
    }
}

/// A group of stories for one component, like a Storybook CSF file.
///
/// Subclass it anywhere in the app or the test bundle; every subclass is found at runtime, so
/// there is no list to register it in.
///
/// ```swift
/// final class HintRowStories: StoryCollection {
///     override class var title: String { "Components/HintRow" }
///     override class var stories: [Story] {
///         [
///             Story("Default") { HintRow() },
///             Story("Custom content") { HintRow(title: "Open Storybook", hint: "npm run storybook") },
///         ]
///     }
/// }
/// ```
@MainActor
open class StoryCollection {
    /// The Storybook title, such as `"Components/HintRow"`. Defaults to the class name without a
    /// trailing `Stories`.
    open class var title: String {
        let name = String(describing: self)
        if name.hasSuffix("Stories"), name.count > "Stories".count {
            return String(name.dropLast("Stories".count))
        }
        return name
    }

    /// The stories in this collection, in display order.
    open class var stories: [Story] { [] }
}
