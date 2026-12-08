import Foundation

struct Waits: Codable, Hashable {
    let kind: String
    let text: String
}

struct Ask: Codable, Hashable {
    let tool: String
    let detail: String
    var question: Bool? = nil
    var labels: [String]? = nil
    var isPermission: Bool { question != true }
}

struct Choice: Codable, Hashable {
    let n: Int
    let label: String
}

struct Session: Codable, Hashable {
    let id: String
    let index: Int
    let name: String
    let folder: String
    let sid: String
    let running: Bool
    var state: String
    let last: String
    var options: [Choice]
    var question: String
    let branch: String
    let prompt: String?
    let title: String?
    let activity: Double
    let agent: String?
    let device: String?
    let offline: Bool?
    let preparedAs: String?
    let fetch: FetchInfo?
    var fetchable: Bool? = nil
    let waits: Waits?
    var folderBlocked: String? = nil
    let ask: Ask?

    var shown: Session {
        guard state == "idle", let w = waits else { return self }
        var s = self
        s.state = "needs"
        s.question = w.kind == "draft" ? "Not sent: \(w.text)" : w.text
        s.options = []
        return s
    }

    var agentId: String { agent ?? "claude" }
    var isCodex: Bool { agentId == "codex" }
    var isOtherAgent: Bool { Agents.isOther(agentId) }
    var agentName: String { Agents.name(agentId) }
    var isRemote: Bool { device != nil }
    var isOffline: Bool { offline == true }
    var isPending: Bool { sessionState == .preparing || sessionState == .failed }
    var canFetch: Bool { isRemote && fetchable == true && !isPending && !isOffline }
    var isFetching: Bool { fetch?.state == "fetching" }
    var sessionState: SessionState { SessionState(rawValue: state) ?? .idle }
    var folderName: String { (folder as NSString).lastPathComponent }
}

enum SessionState: String {
    case needs, working, idle, stopped, elsewhere
    case starting
    case preparing
    case failed

    var label: String {
        switch self {
        case .needs: return "Needs you"
        case .working: return "Working"
        case .starting: return "Starting"
        case .idle: return "Ready"
        case .stopped: return "Not running"
        case .elsewhere: return "Open elsewhere"
        case .preparing: return "Preparing"
        case .failed: return "Did not start"
        }
    }

    var rank: Int {
        switch self {
        case .needs, .failed: return 0
        case .working, .preparing, .starting: return 1
        case .idle: return 2
        case .elsewhere: return 3
        case .stopped: return 4
        }
    }
}

struct RouteChoice: Codable, Hashable {
    let id: String
    let name: String
}

struct Route: Codable, Hashable {
    let id: String
    let ts: Double
    let text: String
    let status: String
    let reason: String?
    let error: String?
    let target: String?
    let targetName: String?
    let decided: String?
    let confidence: Double?
    let choices: [RouteChoice]?
    let folder: String?
    let newName: String?
    let parent: String?
    let part: String?
    let tasks: [String]?

    var statusLabel: String {
        switch status {
        case "split": return "Split into tasks"
        case "routing": return "Finding the right session…"
        case "sending": return "Sending…"
        case "handing-off": return "Moving the work to this Mac…"
        case "briefing": return "Writing background for the new session…"
        case "queued": return "Waiting for the session"
        case "sent": return "Sent"
        case "ask": return "Which session?"
        case "error": return "Failed"
        default: return status
        }
    }
}

struct StateMessage: Codable {
    let type: String?
    let sessions: [Session]
    let routes: [Route]?
    let defaultFolder: String?
    let restoring: Bool?
    let peers: [PeerInfo]?
    let joins: [JoinRequest]?
    let confirms: [PendingConfirm]?
    let authKeyId: String?
    let devicesRev: Int?
    let tidy: [TidyJob]?

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        type = try c.decodeIfPresent(String.self, forKey: .type)
        sessions = (try c.decode([Lossy<Session>].self, forKey: .sessions)).compactMap(\.value?.shown)
        routes = (try c.decodeIfPresent([Lossy<Route>].self, forKey: .routes))?.compactMap(\.value)
        defaultFolder = try c.decodeIfPresent(String.self, forKey: .defaultFolder)
        restoring = try c.decodeIfPresent(Bool.self, forKey: .restoring)
        peers = (try? c.decodeIfPresent([Lossy<PeerInfo>].self, forKey: .peers))??.compactMap(\.value)
        joins = (try? c.decodeIfPresent([Lossy<JoinRequest>].self, forKey: .joins))??.compactMap(\.value)
        confirms = (try? c.decodeIfPresent([Lossy<PendingConfirm>].self, forKey: .confirms))??.compactMap(\.value)
        authKeyId = try? c.decodeIfPresent(String.self, forKey: .authKeyId)
        devicesRev = try? c.decodeIfPresent(Int.self, forKey: .devicesRev)
        tidy = (try? c.decodeIfPresent([Lossy<TidyJob>].self, forKey: .tidy))??.compactMap(\.value)
    }
}

struct JoinRequest: Codable, Hashable {
    let id: String
    let name: String
    let os: String
    let host: String?
    let title: String
    let system: String
    let digits: String?
    let detail: String?
    let notice: String?
}

struct Lossy<T: Decodable>: Decodable {
    let value: T?
    init(from decoder: Decoder) throws { value = try? T(from: decoder) }
}

struct HistoryItem: Codable, Hashable {
    let sid: String
    let mtime: Double
    let title: String
    let first: String
    let agent: String?

    var agentId: String { agent ?? "claude" }
}

enum Agents {
    static let ids = ["claude", "codex", "omp", "agy", "opencode"]
    static func isOther(_ id: String) -> Bool { ids.contains(id) && id != "claude" }
    static func filter(segment: Int) -> String? { ids.indices.contains(segment - 1) ? ids[segment - 1] : nil }
    static func name(_ id: String) -> String {
        switch id {
        case "codex": return "Codex"
        case "omp": return "oh-my-pi"
        case "agy": return "Antigravity"
        case "opencode": return "OpenCode"
        default: return "Claude"
        }
    }
    static func longName(_ id: String) -> String { id == "claude" ? "Claude Code" : name(id) }
    static func tool(_ id: String) -> String {
        switch id {
        case "codex": return "the Codex CLI"
        case "omp": return "oh-my-pi (omp)"
        case "agy": return "Antigravity (agy)"
        case "opencode": return "OpenCode (opencode)"
        default: return "Claude Code"
        }
    }
}

struct AgentInfo: Codable, Hashable {
    let id: String
    let name: String
    let available: Bool
    let reason: String?
}

struct FetchInfo: Codable, Hashable {
    let id: String
    let state: String
    let step: String
    let error: String
    let branch: String
    let commit: String
    let repo: String
    let dirty: Int

    func text(_ device: String) -> String {
        switch state {
        case "fetching": return "Fetching the result from \(device): \(step)…"
        case "fetched":
            let left = dirty > 0 ? " \(dirty) uncommitted file(s) on \(device) were not fetched." : ""
            return "\(step): \(branch) at \(commit) in \(repo). Your checkout did not change.\(left)"
        default: return "Fetch result failed: \(error)"
        }
    }
}

struct PeerInfo: Codable, Hashable {
    let device: String
    let online: Bool
    var update: String? = nil
    var error: String? = nil
    var progress: String? = nil
    var transport: String? = nil
    var tidy: Bool? = nil

    var note: String? {
        if update == "updating" {
            let step = progress ?? ""
            if step.isEmpty { return "updating…" }
            return online || step.hasSuffix("…") ? step : "offline · \(step)"
        }
        var parts: [String] = online ? [] : ["offline"]
        if update == "needed" { parts.append("update needed") } else if update == "failed" { parts.append("update failed") }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
    var canUpdate: Bool { update == "needed" || update == "failed" }
    var showsUpdateButton: Bool { canUpdate }
    static func updateAllCount(_ peers: [PeerInfo]) -> Int {
        let n = peers.filter(\.canUpdate).count
        return n >= 2 ? n : 0
    }
}
struct PeerList: Codable {
    let peers: [PeerInfo]
}

struct RecentFolder: Codable, Hashable {
    let folder: String
    let mtime: Double
}

func shortPath(_ p: String) -> String {
    let home = NSHomeDirectory()
    return p.hasPrefix(home) ? "~" + p.dropFirst(home.count) : p
}

func ago(_ ms: Double) -> String {
    guard ms > 0 else { return "" }
    let s = max(0, Date().timeIntervalSince1970 - ms / 1000)
    if s < 60 { return "now" }
    if s < 3600 { return "\(Int(s / 60))m" }
    if s < 86400 { return "\(Int(s / 3600))h" }
    return "\(Int(s / 86400))d"
}
