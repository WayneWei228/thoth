import Foundation

struct TidyDecision: Codable, Hashable {
    let id: String
    let close: Bool
    var reason: String = ""

    init(id: String, close: Bool, reason: String = "") { self.id = id; self.close = close; self.reason = reason }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        close = (try? c.decode(Bool.self, forKey: .close)) ?? false
        reason = (try? c.decode(String.self, forKey: .reason)) ?? ""
    }
}

struct TidyJob: Codable, Hashable {
    let id: String
    let status: String
    var device: String? = nil
    var sessions: [TidyDecision]? = nil
    var error: String? = nil

    var scope: String { device ?? "" }
}

final class TidyFollow {
    static let pendingSeconds = 30.0
    var starting: Set<String> = []
    private var jobs: [TidyJob] = []
    private var mine: [String: String] = [:]
    private var watched: Set<String> = []
    private var ended: Set<String> = []
    private var missing: Set<String> = []
    private var startedAt: [String: Double] = [:]
    private let now: () -> Double

    init(now: @escaping () -> Double = { Date().timeIntervalSince1970 }) { self.now = now }

    func busy(_ scope: String) -> Bool {
        starting.contains(scope) || jobs.contains { $0.status == "running" && $0.scope == scope }
            || mine.contains { $0.value == scope && !watched.contains($0.key) && !ended.contains($0.key) }
    }

    func started(_ scope: String, id: String) {
        starting.remove(scope)
        for old in missing where mine[old] == scope { mine[old] = nil; ended.insert(old) }
        mine[id] = scope
        startedAt[id] = now()
    }
    func startFailed(_ scope: String) { starting.remove(scope) }

    func update(_ list: [TidyJob]) -> (apply: [TidyJob], errors: [String]) {
        var apply: [TidyJob] = [], errors: [String] = []
        for j in list where !ended.contains(j.id) {
            if j.status == "running" { watched.insert(j.id); continue }
            ended.insert(j.id)
            let ours = mine[j.id] != nil
            if j.status == "done" && (ours || watched.contains(j.id)) { apply.append(j) }
            if j.status == "failed" && ours { errors.append(j.error ?? "Tidy did not finish") }
        }
        let ids = Set(list.map(\.id))
        for (id, scope) in mine.sorted(by: { $0.key < $1.key }) where !ids.contains(id) && watched.contains(id) && !ended.contains(id) && !missing.contains(id) {
            missing.insert(id)
            let who = scope.isEmpty ? "this computer" : scope
            errors.append("Tidy on \(who) stopped: \(who) does not answer")
        }
        for (id, at) in startedAt.sorted(by: { $0.key < $1.key }) {
            if watched.contains(id) || ended.contains(id) || ids.contains(id) { startedAt[id] = nil; continue }
            if now() - at <= Self.pendingSeconds { continue }
            startedAt[id] = nil
            watched.insert(id)
            missing.insert(id)
            let scope = mine[id] ?? ""
            let who = scope.isEmpty ? "this computer" : scope
            errors.append("Tidy on \(who) did not start: \(who) does not answer")
        }
        jobs = list
        return (apply, errors)
    }
}

struct GroupButtons: Equatable {
    let tidy: String
    let select: String
    let disabled: String
    let tidyDisabled: String

    init(scope: String, offline: Bool, count: Int, busy: Bool, selecting: Bool, current: String, older: Bool = false) {
        let here = selecting && current == scope
        tidy = busy ? "Tidying…" : "Tidy"
        select = here ? "Done" : "Select"
        disabled = offline ? "\(scope.isEmpty ? "This computer" : scope) is offline" : count == 0 && !here ? "No sessions" : ""
        tidyDisabled = !disabled.isEmpty ? disabled : older ? "Update \(scope) to use Tidy on it" : ""
    }
}

struct ScopedSelection: Equatable {
    struct Item { let id: String; let device: String?; let busy: Bool; let offline: Bool }

    private(set) var active = false
    private(set) var scope = ""
    private(set) var checked: Set<String> = []
    private(set) var hints: [String: String] = [:]
    private(set) var aiTicked: Set<String> = []

    mutating func start(scope s: String = "") { self = ScopedSelection(); active = true; scope = s }
    mutating func stop() { self = ScopedSelection() }

    mutating func pressSelect(_ s: String) { if active && scope == s { stop() } else { start(scope: s) } }

    func tickable(device: String?) -> Bool { (device ?? "") == scope }

    mutating func toggle(_ id: String) {
        if checked.contains(id) { checked.remove(id) } else { checked.insert(id) }
        aiTicked.remove(id)
    }

    mutating func toggleAll(_ ids: Set<String>) { checked = checked == ids ? [] : ids; aiTicked = [] }

    func toClose(_ items: [Item]) -> [String] { items.filter { tickable(device: $0.device) && checked.contains($0.id) }.map(\.id) }

    mutating func apply(_ job: TidyJob) {
        let list = job.sessions ?? []
        let close = Set(list.filter(\.close).map(\.id))
        let hand = active && scope == job.scope ? checked : []
        start(scope: job.scope)
        checked = hand.union(close)
        hints = Dictionary(list.filter { !$0.reason.isEmpty }.map { ($0.id, $0.reason) }, uniquingKeysWith: { a, _ in a })
        aiTicked = close.subtracting(hand)
    }

    mutating func reconcile(_ items: [Item]) {
        guard active else { return }
        checked.formIntersection(items.map(\.id))
        if !items.contains(where: { tickable(device: $0.device) && !$0.offline }) { stop(); return }
        for x in items where aiTicked.contains(x.id) && x.busy { checked.remove(x.id); aiTicked.remove(x.id) }
    }
}
