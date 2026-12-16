import SwiftUI

/// Places a story's content according to its layout. Shared by the capture and `StoryBrowser`.
struct StoryCanvas: View {
    let story: Story

    var body: some View {
        let content = story.makeContent()
        switch story.layout {
        case .padded:
            content
                .frame(maxWidth: .infinity, alignment: .topLeading)
                .padding(16)
        case .centered:
            content
                .frame(maxWidth: .infinity, alignment: .top)
                .padding(16)
        case .fullscreen:
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}
