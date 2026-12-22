import SwiftUI
import UIKit

/// Renders one story into a PNG, in its own window above the host app's UI.
@MainActor
final class StoryRenderer {
    private let scene: UIWindowScene
    private let screenBounds: CGRect
    private let scale: CGFloat

    /// Taller padded stories fail instead of producing a huge image.
    private let maxHeight: CGFloat = 20_000
    /// A capture is taken when two consecutive draws are identical; this many draws at most.
    private let maxDraws = 12

    init(scene: UIWindowScene) {
        self.scene = scene
        screenBounds = scene.screen.bounds
        scale = scene.screen.scale
    }

    func render(_ story: Story, theme: StoryTheme) throws -> Data {
        let window = UIWindow(windowScene: scene)
        window.windowLevel = .alert + 1
        // The theme, and traits the simulator's settings could change, are fixed on this window only.
        window.overrideUserInterfaceStyle = theme.userInterfaceStyle
        window.traitOverrides.preferredContentSizeCategory = .large
        window.traitOverrides.legibilityWeight = .regular
        window.traitOverrides.accessibilityContrast = .normal
        window.traitOverrides.layoutDirection = .leftToRight
        window.backgroundColor = .systemBackground
        // Core Animation time stands still in this window, so animations that UIKit still runs
        // (an activity indicator's spin) always show their first frame.
        window.layer.speed = 0

        let host = UIHostingController(rootView: CaptureRoot(story: story))
        host.view.backgroundColor = .systemBackground
        host.view.autoresizingMask = []
        let fitsContent = story.layout != .fullscreen
        if fitsContent {
            host.safeAreaRegions = []
        }
        // The story's view sits in a plain container, so it can be taller than the window and be
        // shifted up for each screen-sized tile.
        let container = UIViewController()
        container.view.backgroundColor = .systemBackground
        container.addChild(host)
        container.view.addSubview(host.view)
        host.view.frame = screenBounds
        host.didMove(toParent: container)

        window.frame = screenBounds
        window.rootViewController = container
        window.isHidden = false
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }
        window.layoutIfNeeded()

        // The first size, before the run loop turns: `onAppear` and `.task` then run at it.
        if fitsContent { try fit(window: window, host: host) }
        return try snapshot(window: window, host: host, fitsContent: fitsContent)
    }

    /// Sizes the window and the story's view to the height the content has now.
    private func fit(window: UIWindow, host: UIHostingController<CaptureRoot>) throws {
        let width = screenBounds.width
        let fitting = host.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude))
        guard fitting.height.isFinite, fitting.height > 0 else {
            throw StorydiffError("The story has no height (measured \(fitting.height) pt).")
        }
        guard fitting.height <= maxHeight else {
            throw StorydiffError("The story is \(Int(fitting.height)) pt tall, over the \(Int(maxHeight)) pt limit. "
                + "Give it a fixed height or use layout: .fullscreen.")
        }
        // Whole pixels, so the image size never depends on rounding.
        let size = CGSize(width: width, height: (fitting.height * scale).rounded(.up) / scale)
        guard host.view.frame.size != size else { return }
        // The render server only snapshots windows up to the screen's size: taller content
        // is drawn in tiles.
        window.frame = CGRect(x: 0, y: 0, width: size.width, height: min(size.height, screenBounds.height))
        host.view.frame = CGRect(origin: .zero, size: size)
        window.layoutIfNeeded()
    }

    /// Draws the story until two consecutive draws match, in size and pixels, so that late layout
    /// passes, `onAppear` state changes and image loads have landed. The height is measured before
    /// each draw: a story that grows once its data is there must not be cropped.
    private func snapshot(window: UIWindow, host: UIHostingController<CaptureRoot>, fitsContent: Bool) throws -> Data {
        let content: UIView = host.view
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        format.opaque = true
        // 8-bit sRGB, whatever the simulated display supports.
        format.preferredRange = .standard

        var previous: Data?
        for draw in 0..<maxDraws {
            RunLoop.main.run(until: Date(timeIntervalSinceNow: draw == 0 ? 0.05 : 0.1))
            if fitsContent { try fit(window: window, host: host) }
            let size = content.frame.size
            let tileHeight = window.bounds.height
            let tileOffsets = Array(stride(from: 0, to: size.height, by: tileHeight))
            var drawn = true
            let image = UIGraphicsImageRenderer(size: size, format: format).image { _ in
                for offset in tileOffsets {
                    content.frame.origin.y = -offset
                    let tile = CGRect(x: 0, y: offset, width: size.width, height: tileHeight)
                    drawn = window.drawHierarchy(in: tile, afterScreenUpdates: true) && drawn
                }
                content.frame.origin.y = 0
            }
            guard drawn else {
                throw StorydiffError("drawHierarchy(in:afterScreenUpdates:) could not draw the story.")
            }
            guard let png = image.pngData() else {
                throw StorydiffError("Could not encode the screenshot as PNG.")
            }
            if png == previous { return png }
            previous = png
        }
        print("Storydiff: warning: the story kept changing over \(maxDraws) draws (an endless animation?); "
            + "using the last one.")
        return previous!
    }
}

/// The story with the environment fixed for repeatable captures.
private struct CaptureRoot: View {
    let story: Story

    var body: some View {
        StoryCanvas(story: story)
            // Padded and centered stories take their ideal height, which the window is sized to.
            .fixedSize(horizontal: false, vertical: story.layout != .fullscreen)
            .environment(\.locale, Locale(identifier: "en_US"))
            .environment(\.timeZone, TimeZone(identifier: "UTC") ?? .current)
            .environment(\.dynamicTypeSize, .large)
            .transaction { transaction in
                transaction.animation = nil
                transaction.disablesAnimations = true
            }
    }
}
