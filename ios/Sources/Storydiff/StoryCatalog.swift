import Foundation
import ObjectiveC

/// A story together with its collection's title and its Storybook id.
struct StoryEntry {
    let id: String
    let title: String
    let story: Story
    /// Position in discovery order (title, then the collection's own order). Keeps entries
    /// distinct in lists even when two of them share an id.
    let index: Int

    var name: String { story.name }
}

enum StoryID {
    /// Storybook's id rule for one part: lowercase, runs of anything but `[a-z0-9]` become `-`,
    /// and `-` is trimmed from both ends.
    static func slug(_ string: String) -> String {
        var result = ""
        var pendingDash = false
        for scalar in string.lowercased().unicodeScalars {
            if ("a"..."z").contains(scalar) || ("0"..."9").contains(scalar) {
                if pendingDash, !result.isEmpty { result.append("-") }
                pendingDash = false
                result.unicodeScalars.append(scalar)
            } else {
                pendingDash = true
            }
        }
        return result
    }

    static func make(title: String, name: String) -> String {
        slug(title) + "--" + slug(name)
    }

    /// A file-name-safe form of an id: anything but `[a-zA-Z0-9._-]` becomes `-`.
    static func safe(_ string: String) -> String {
        String(string.unicodeScalars.map { scalar -> Character in
            switch scalar {
            case "a"..."z", "A"..."Z", "0"..."9", ".", "_", "-": Character(scalar)
            default: "-"
            }
        })
    }
}

@MainActor
enum StoryCatalog {
    private static var cached: [StoryEntry]?

    /// Every story of every `StoryCollection` subclass, sorted by title and then kept in each
    /// collection's own order.
    static func entries() -> [StoryEntry] {
        if let cached { return cached }
        let collections = discoverCollections().collections.sorted {
            ($0.title, String(reflecting: $0)) < ($1.title, String(reflecting: $1))
        }
        var entries: [StoryEntry] = []
        for collection in collections {
            let title = collection.title
            for story in collection.stories {
                entries.append(StoryEntry(
                    id: StoryID.make(title: title, name: story.name),
                    title: title,
                    story: story,
                    index: entries.count
                ))
            }
        }
        cached = entries
        return entries
    }

    struct Discovery {
        var collections: [StoryCollection.Type] = []
        /// Names of subclasses of a *different* copy of `StoryCollection`, which happens when
        /// Storydiff is linked into both the app and its test bundle.
        var foreignCollections: [String] = []
    }

    /// Finds `StoryCollection` subclasses through the Objective-C runtime, like Quick finds specs.
    ///
    /// Only `objc_getClassList`, `class_getSuperclass` and `class_getName` touch the other classes;
    /// none of them sends a message, so no unrelated class gets `+initialize`d.
    static func discoverCollections() -> Discovery {
        let base: AnyClass = StoryCollection.self
        let basePointer = unsafeBitCast(base, to: UnsafeRawPointer.self)
        let baseName = String(cString: class_getName(base))

        var capacity = Int(objc_getClassList(nil, 0))
        var buffer = UnsafeMutablePointer<AnyClass>.allocate(capacity: capacity)
        var count = Int(objc_getClassList(AutoreleasingUnsafeMutablePointer(buffer), Int32(capacity)))
        // Images loaded in between can add classes: retry with room for them.
        while count > capacity {
            buffer.deallocate()
            capacity = count + 64
            buffer = UnsafeMutablePointer<AnyClass>.allocate(capacity: capacity)
            count = Int(objc_getClassList(AutoreleasingUnsafeMutablePointer(buffer), Int32(capacity)))
        }
        defer { buffer.deallocate() }

        var foreignBases = Set<UnsafeRawPointer>()
        for i in 0..<count {
            let cls: AnyClass = buffer[i]
            let pointer = unsafeBitCast(cls, to: UnsafeRawPointer.self)
            if pointer != basePointer, String(cString: class_getName(cls)) == baseName {
                foreignBases.insert(pointer)
            }
        }

        var discovery = Discovery()
        for i in 0..<count {
            let cls: AnyClass = buffer[i]
            var superclass: AnyClass? = class_getSuperclass(cls)
            while let current = superclass {
                let pointer = unsafeBitCast(current, to: UnsafeRawPointer.self)
                if pointer == basePointer {
                    if let collection = cls as? StoryCollection.Type {
                        discovery.collections.append(collection)
                    }
                    break
                }
                if foreignBases.contains(pointer) {
                    discovery.foreignCollections.append(String(cString: class_getName(cls)))
                    break
                }
                superclass = class_getSuperclass(current)
            }
        }
        return discovery
    }
}
