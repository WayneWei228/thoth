import Foundation

enum SidebarOrder {
    static let key = "sidebarSessionOrder"

    static func apply(manual: [String], to auto: [String]) -> [String] {
        let rank = Dictionary(manual.enumerated().map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
        let fresh = auto.filter { rank[$0] == nil }
        let placed = auto.filter { rank[$0] != nil }.sorted { rank[$0]! < rank[$1]! }
        return fresh + placed
    }

    static func move(_ id: String, toGap gap: Int, in section: [String]) -> [String] {
        guard let from = section.firstIndex(of: id) else { return section }
        var out = section
        out.remove(at: from)
        let target = gap > from ? gap - 1 : gap
        out.insert(id, at: max(0, min(target, out.count)))
        return out
    }

    static func save(section: [String], into manual: [String]) -> [String] {
        let moved = Set(section)
        return section + manual.filter { !moved.contains($0) }
    }

    static func prune(_ manual: [String], keep: Set<String>) -> [String] {
        manual.filter { keep.contains($0) }
    }

    static func gap(from source: Int, to row: Int, sections: [String?]) -> Int? {
        guard sections.indices.contains(source), let sec = sections[source] else { return nil }
        let inSection = row < sections.count && sections[row] == sec
        let atEnd = row > 0 && row <= sections.count && sections[row - 1] == sec
        guard inSection || atEnd else { return nil }
        return sections[..<row].filter { $0 == sec }.count
    }

    static func load() -> [String] { UserDefaults.standard.stringArray(forKey: key) ?? [] }
    static func store(_ manual: [String]) { UserDefaults.standard.set(manual, forKey: key) }
}
