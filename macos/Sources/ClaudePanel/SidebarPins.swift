import Foundation

enum SidebarPins {
    static let key = "sidebarPinnedSessions"

    static func first(_ ids: [String], pinned: [String]) -> [String] {
        let set = Set(pinned)
        return ids.filter { set.contains($0) } + ids.filter { !set.contains($0) }
    }

    static func toggled(_ id: String, in pinned: [String]) -> [String] {
        pinned.contains(id) ? pinned.filter { $0 != id } : pinned + [id]
    }

    static func closable(_ ids: [String], pinned: [String]) -> [String] {
        let set = Set(pinned)
        return ids.filter { !set.contains($0) }
    }

    static func load() -> [String] { UserDefaults.standard.stringArray(forKey: key) ?? [] }
    static func store(_ pinned: [String]) { UserDefaults.standard.set(pinned, forKey: key) }
}
