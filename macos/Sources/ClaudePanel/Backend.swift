import AppKit
import Foundation

final class Backend {
    static let shared = Backend()

    let port = Instance.port
    var base: URL { URL(string: "http://127.0.0.1:\(port)")! }
    var origin: String { "http://127.0.0.1:\(port)" }

    private(set) var sessions: [Session] = []
    private var allSessions: [Session] = []
    private(set) var routes: [Route] = []
    private(set) var peers: [PeerInfo] = []
    private(set) var tidy: [TidyJob] = []
    private(set) var defaultFolder = ""
    private(set) var connected = false
    private(set) var restoring = false
    private(set) var joins: [JoinRequest] = []
    private(set) var confirms: [PendingConfirm] = []

    var onChange: [() -> Void] = []
    var onDevicesChanged: [() -> Void] = []
    private var devicesRev: Int?

    private var socket: URLSessionWebSocketTask?
    private var serverProcess: Process?
    private var lastKey = ""

    var repoDir: String {
        if let env = ProcessInfo.processInfo.environment["CC_PANEL_DIR"] { return env }
        if let plist = Bundle.main.object(forInfoDictionaryKey: "CCPanelRepo") as? String, !plist.isEmpty { return plist }
        let installed = NSHomeDirectory() + "/.local/share/claude-panel/app"
        if FileManager.default.fileExists(atPath: installed + "/server.ts") { return installed }
        return NSHomeDirectory() + "/code/cc-panel"
    }

    var builtFrom: String {
        if let plist = Bundle.main.object(forInfoDictionaryKey: "CCPanelRepo") as? String, !plist.isEmpty { return plist }
        return repoDir
    }

    private(set) var serverNote: String?
    private var askingOwner = false
    private var lastAsk = Date.distantPast

    func start() {
        ping { [weak self] ok in
            guard let self else { return }
            if ok { self.connect() } else { self.askOwner() }
        }
    }

    private func askOwner() {
        let script = builtFrom + "/scripts/app-server.ts"
        guard FileManager.default.fileExists(atPath: script) else {
            setNote("Thoth cannot check who starts its server: \(script) is missing. Install Thoth again.")
            scheduleReconnect()
            return
        }
        if askingOwner || Date().timeIntervalSince(lastAsk) < 10 { scheduleReconnect(); return }
        askingOwner = true
        lastAsk = Date()
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        p.arguments = ["node", script, repoDir]
        p.currentDirectoryURL = URL(fileURLWithPath: builtFrom)
        p.environment = Instance.serverEnvironment(nodeEnvironment())
        let out = Pipe()
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        p.terminationHandler = { [weak self] _ in
            let data = out.fileHandleForReading.readDataToEndOfFile()
            DispatchQueue.main.async { self?.ownerAnswered(data, script: script) }
        }
        do { try p.run() } catch {
            askingOwner = false
            setNote("Thoth could not run node to start its server: \(error.localizedDescription)")
            scheduleReconnect()
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { if p.isRunning { p.terminate() } }
    }

    private func ownerAnswered(_ data: Data, script: String) {
        askingOwner = false
        let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        switch o?["action"] as? String {
        case "spawn":
            setNote(nil)
            launchServer()
        case "launchd", "none":
            setNote(o?["message"] as? String)
            scheduleReconnect()
        default:
            setNote("Thoth could not check who starts its server (\(script) gave no answer).")
            scheduleReconnect()
        }
    }

    private func setNote(_ note: String?) {
        guard note != serverNote else { return }
        serverNote = note
        notify()
    }

    private func nodeEnvironment() -> [String: String] {
        var env = ProcessInfo.processInfo.environment
        let share = NSHomeDirectory() + "/.local/share/claude-panel"
        let bundleNode = repoDir == share + "/app" ? [share + "/node/bin"] : []
        env["PATH"] = (bundleNode + [NSHomeDirectory() + "/.local/bin",
                       "/opt/homebrew/bin", "/opt/homebrew/opt/node@22/bin",
                       "/usr/local/bin", "/usr/bin", "/bin", env["PATH"] ?? ""]).joined(separator: ":")
        return env
    }

    private func ping(_ done: @escaping (Bool) -> Void) {
        var req = URLRequest(url: base.appendingPathComponent("api/state"))
        req.timeoutInterval = 1
        URLSession.shared.dataTask(with: req) { _, resp, _ in
            let ok = (resp as? HTTPURLResponse)?.statusCode == 200
            DispatchQueue.main.async { done(ok) }
        }.resume()
    }

    private func launchServer() {
        let script = repoDir + "/server.ts"
        guard FileManager.default.fileExists(atPath: script) else {
            NSLog("Thoth: server.ts not found at \(script)")
            scheduleReconnect()
            return
        }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        p.arguments = ["node", script]
        p.currentDirectoryURL = URL(fileURLWithPath: repoDir)
        p.environment = Instance.serverEnvironment(nodeEnvironment())
        let logDir = Instance.home
        try? FileManager.default.createDirectory(atPath: logDir, withIntermediateDirectories: true)
        let logPath = logDir + "/server.log"
        if !FileManager.default.fileExists(atPath: logPath) { FileManager.default.createFile(atPath: logPath, contents: nil) }
        if let log = FileHandle(forWritingAtPath: logPath) {
            log.seekToEndOfFile()
            p.standardOutput = log
            p.standardError = log
        }
        do { try p.run(); serverProcess = p } catch { NSLog("Thoth: cannot start server: \(error)") }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in self?.connect() }
    }

    private func connect() {
        var req = URLRequest(url: URL(string: "ws://127.0.0.1:\(port)/ws/state?app=1")!)
        req.setValue(origin, forHTTPHeaderField: "Origin")
        let task = URLSession.shared.webSocketTask(with: req)
        socket = task
        task.resume()
        receive(task)
    }

    private func receive(_ task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            guard let self else { return }
            switch result {
            case .failure:
                DispatchQueue.main.async {
                    self.connected = false
                    self.notify()
                    self.scheduleReconnect()
                }
            case .success(let msg):
                var data: Data?
                switch msg {
                case .string(let s): data = s.data(using: .utf8)
                case .data(let d): data = d
                @unknown default: break
                }
                if let data, let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any], o["type"] as? String == "permAsk" {
                    if let p = o["perm"] as? [String: Any], let id = p["id"] as? String, let name = p["name"] as? String,
                       let pane = p["pane"] as? String, pane.hasPrefix("x-apple.systempreferences:") {
                        let perm = PermissionGuide.Perm(id: id, name: name, pane: pane)
                        DispatchQueue.main.async { PermissionGuide.shared.ask(perm, appPath: o["app"] as? String, session: o["session"] as? String ?? "") }
                    }
                } else if let data, let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any], o["type"] as? String == "joinNotice",
                          let jd = try? JSONSerialization.data(withJSONObject: o["join"] ?? [:]), let j = try? JSONDecoder().decode(JoinRequest.self, from: jd) {
                    DispatchQueue.main.async { AppDelegate.shared.notifyJoin(j) }
                } else if let data, let state = try? JSONDecoder().decode(StateMessage.self, from: data) {
                    DispatchQueue.main.async { self.apply(state) }
                }
                self.receive(task)
            }
        }
    }

    func fetchSetupDone(_ done: @escaping (Bool?) -> Void) {
        var req = URLRequest(url: base.appendingPathComponent("api/setup"))
        req.timeoutInterval = 4
        URLSession.shared.dataTask(with: req) { data, resp, _ in
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            var result: Bool?
            if code == 404 { result = true }
            else if code == 200, let o = data.flatMap({ try? JSONSerialization.jsonObject(with: $0) }) as? [String: Any] { result = (o["done"] as? Bool) ?? true }
            DispatchQueue.main.async { done(result) }
        }.resume()
    }

    func diagnostics() -> String {
        let fm = FileManager.default
        var l = ["Thoth diagnostics",
                 "time: \(Date())",
                 "macOS: \(ProcessInfo.processInfo.operatingSystemVersionString)",
                 "app version: \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?")",
                 "port: \(port)", "home: \(Instance.home)", "repo: \(repoDir)",
                 "server.ts present: \(fm.fileExists(atPath: repoDir + "/server.ts"))",
                 "server process started by app: \(serverProcess.map { "pid \($0.processIdentifier), running \($0.isRunning)" } ?? "no")",
                 "connected: \(connected)",
                 "server note: \(serverNote ?? "none")"]
        if let log = try? String(contentsOfFile: Instance.home + "/server.log", encoding: .utf8) {
            l += ["", "server.log (last 40 lines):"] + log.split(separator: "\n", omittingEmptySubsequences: false).suffix(40).map(String.init)
        } else {
            l.append("server.log: not found in \(Instance.home)")
        }
        return l.joined(separator: "\n")
    }

    private func scheduleReconnect() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in self?.start() }
    }

    static func changeKey(_ state: StateMessage) -> String {
        let parts: [String] = [
            state.sessions.map(sessionKey).joined(separator: "\n"),
            (state.routes ?? []).map(routeKey).joined(separator: ","),
            String(state.restoring == true),
            (state.peers ?? []).map(peerKey).joined(separator: ","),
            (state.joins ?? []).map(joinKey).joined(separator: ","),
            (state.confirms ?? []).map(\.id).joined(separator: ","),
            (state.tidy ?? []).map { "\($0.id)/\($0.status)" }.joined(separator: ","),
        ]
        return parts.joined(separator: "#")
    }

    private static func sessionKey(_ s: Session) -> String {
        let fetch: String = s.fetch.map { f in [f.id, f.state, f.step].joined(separator: "/") } ?? ""
        let fields: [String] = [
            s.id, s.name, s.state, s.last, s.question, String(s.options.count),
            s.title ?? "", s.prompt ?? "", s.branch, s.device ?? "", String(s.isOffline), fetch,
            s.ask?.tool ?? "", s.ask?.detail ?? "", s.options.map(\.label).joined(separator: "\u{1}"), s.waits?.kind ?? "",
        ]
        return fields.joined(separator: "|")
    }

    private static func routeKey(_ r: Route) -> String {
        [r.id, r.status, r.target ?? ""].joined(separator: "|")
    }

    private static func peerKey(_ p: PeerInfo) -> String {
        [p.device, String(p.online), p.update ?? "", p.error ?? "", p.progress ?? "", p.transport ?? "", String(p.tidy ?? true)].joined(separator: "|")
    }

    private static func joinKey(_ j: JoinRequest) -> String {
        [j.id, j.name, j.os, j.digits ?? ""].joined(separator: "|")
    }

    private func apply(_ state: StateMessage) {
        if !connected || serverNote != nil { serverNote = nil; lastKey = "" }
        if !connected { LocalAuth.shared.hello() }
        connected = true
        let key = Self.changeKey(state)
        let first = allSessions.isEmpty && !state.sessions.isEmpty
        allSessions = state.sessions
        Closing.seen(allSessions.map(\.id))
        let shown = allSessions.filter { !Closing.hides($0.id) }
        sessions = shown
        restoring = state.restoring ?? false
        peers = state.peers ?? []
        tidy = state.tidy ?? []
        joins = state.joins ?? []
        confirms = (state.confirms ?? []).filter { $0.from == "api" }
        LocalAuth.shared.onState(state.confirms ?? [])
        LocalAuth.shared.checkKey(state.authKeyId)
        if let rev = state.devicesRev, rev != devicesRev {
            let first = devicesRev == nil
            devicesRev = rev
            if !first { onDevicesChanged.forEach { $0() } }
        }
        routes = state.routes ?? routes
        if let f = state.defaultFolder { defaultFolder = f }
        if key != lastKey || first {
            lastKey = key
            notify()
        }
    }

    private func notify() { onChange.forEach { $0() } }

    func refilter() {
        sessions = allSessions.filter { !Closing.hides($0.id) }
        notify()
    }

    func session(_ id: String?) -> Session? { sessions.first { $0.id == id } }

    @discardableResult
    func post(_ action: String, _ body: [String: Any] = [:], done: (([String: Any]) -> Void)? = nil) -> Void {
        send(action, body, fail: nil, done: done)
    }

    func send(_ action: String, _ body: [String: Any] = [:], fail: ((String) -> Void)?, done: (([String: Any]) -> Void)?) {
        var req = URLRequest(url: base.appendingPathComponent("api/\(action)"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue(origin, forHTTPHeaderField: "Origin")
        req.setValue("app", forHTTPHeaderField: "X-Thoth-Client")
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        req.timeoutInterval = 120
        URLSession.shared.dataTask(with: req) { data, resp, _ in
            let raw = data ?? Data()
            let json = (try? JSONSerialization.jsonObject(with: raw) as? [String: Any]) ?? [:]
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            DispatchQueue.main.async {
                if code == 202, let p = Self.pending(raw) {
                    LocalAuth.shared.confirm(p, done: { done?($0) }, fail: { message in
                        if let fail { fail(message) } else { Toast.error(message) }
                    })
                    return
                }
                if code != 200 {
                    let message = json["error"] as? String ?? (code == 0 ? "The panel server does not answer" : "Request failed")
                    if let fail { fail(message) } else { Toast.error(message) }
                    return
                }
                done?(json)
            }
        }.resume()
    }

    private static func pending(_ data: Data) -> PendingConfirm? {
        struct Reply: Decodable { let pending: PendingConfirm }
        return (try? JSONDecoder().decode(Reply.self, from: data))?.pending
    }

    func get<T: Decodable>(_ path: String, query: [String: String] = [:], as: T.Type, timeout: TimeInterval? = nil, done: @escaping (T?) -> Void) {
        var comps = URLComponents(url: base.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty {
            comps.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) }
            comps.percentEncodedQuery = comps.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        }
        var req = URLRequest(url: comps.url!)
        if let timeout { req.timeoutInterval = timeout }
        URLSession.shared.dataTask(with: req) { data, _, _ in
            let v = data.flatMap { try? JSONDecoder().decode(T.self, from: $0) }
            DispatchQueue.main.async { done(v) }
        }.resume()
    }
}
