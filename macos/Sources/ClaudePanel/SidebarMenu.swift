import AppKit

enum SidebarMenu {
    enum Kind: Equatable { case session(String), other }
    enum Move { case top, up, down }

    struct Neighbours: Equatable {
        let others: [String]
        let above: [String]
        let below: [String]
    }

    static func neighbours(of id: String, in ids: [String]) -> Neighbours {
        guard let i = ids.firstIndex(of: id) else { return .init(others: [], above: [], below: []) }
        return .init(others: ids.filter { $0 != id }, above: Array(ids[..<i]), below: Array(ids[(i + 1)...]))
    }

    static func moved(_ id: String, _ move: Move, in ids: [String]) -> [String]? {
        guard let i = ids.firstIndex(of: id) else { return nil }
        switch move {
        case .top: return i == 0 ? nil : SidebarOrder.move(id, toGap: 0, in: ids)
        case .up: return i == 0 ? nil : SidebarOrder.move(id, toGap: i - 1, in: ids)
        case .down: return i == ids.count - 1 ? nil : SidebarOrder.move(id, toGap: i + 2, in: ids)
        }
    }

    static func group(at row: Int, kinds: [Kind]) -> [String] {
        guard kinds.indices.contains(row), case .session = kinds[row] else { return [] }
        var start = row
        while start > 0, case .session = kinds[start - 1] { start -= 1 }
        var end = row
        while end + 1 < kinds.count, case .session = kinds[end + 1] { end += 1 }
        return kinds[start...end].compactMap { if case .session(let id) = $0 { return id } else { return nil } }
    }

    static func item(_ title: String, enabled: Bool = true, _ fn: @escaping () -> Void) -> NSMenuItem {
        let item = ClosureMenuItem(title: title, handler: fn)
        if !enabled { item.action = nil }
        return item
    }
}
