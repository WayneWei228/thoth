import AppKit
import SwiftTerm

enum TerminalLook {
    static let deviceAttributesWithoutMarginsOrRectangles = "screen-256color"

    static func apply(_ view: TerminalView) {
        view.getTerminal().options.termName = deviceAttributesWithoutMarginsOrRectangles
        view.font = NSFont(name: "SF Mono", size: 13) ?? .monospacedSystemFont(ofSize: 13, weight: .regular)
        view.nativeBackgroundColor = Theme.terminalBG
        view.nativeForegroundColor = NSColor(srgbRed: 0.91, green: 0.90, blue: 0.88, alpha: 1)
        view.caretColor = Theme.accent
        view.optionAsMetaKey = true
        view.translatesAutoresizingMaskIntoConstraints = false
    }
}

enum DetailModes {
    static let all = [0, 1, 2]

    static func modes(_ s: Session, peer: PeerInfo?) -> [Int] {
        guard s.isRemote else { return all }
        if s.isOffline || s.isPending || peer?.online != true || peer?.transport != "ws" { return [0] }
        return all
    }

    static func shown(remembered: Int, modes: [Int]) -> Int { modes.contains(remembered) ? remembered : 0 }

    static func peer(of s: Session, in peers: [PeerInfo]) -> PeerInfo? {
        guard let d = s.device else { return nil }
        return peers.first { $0.device == d }
    }
}

enum TerminalSource {
    static func url(base: URL, win: String, cols: Int, rows: Int) -> URL {
        var c = URLComponents(url: base.appendingPathComponent("ws/term"), resolvingAgainstBaseURL: false)!
        c.scheme = base.scheme == "https" ? "wss" : "ws"
        c.queryItems = [URLQueryItem(name: "win", value: win), URLQueryItem(name: "cols", value: String(cols)),
                        URLQueryItem(name: "rows", value: String(rows))]
        c.percentEncodedQuery = c.percentEncodedQuery?
            .replacingOccurrences(of: ":", with: "%3A").replacingOccurrences(of: "@", with: "%40")
        return c.url!
    }

    static func resize(cols: Int, rows: Int) -> String { "\u{0}resize:\(cols),\(rows)" }

    static func isRefusal(_ text: String) -> Bool { text.hasPrefix("\r\n\u{1b}[2m") }

    static func opensLink(_ link: String) -> Bool {
        guard let u = URL(string: link), let scheme = u.scheme?.lowercased() else { return false }
        return scheme == "http" || scheme == "https"
    }
}

struct RemoteTermLink: Equatable {
    enum Phase: Equatable {
        case idle
        case connecting
        case live
        case waiting
    }
    enum Action: Equatable {
        case connect(win: String, gen: Int, clear: Bool)
        case disconnect
        case retry(gen: Int, after: TimeInterval)
    }
    enum Data: Equatable {
        case ignore
        case first
        case more
        case note
    }

    static let retryDelay: TimeInterval = 3

    private(set) var win: String?
    private(set) var phase: Phase = .idle
    private(set) var gen = 0

    mutating func want(_ w: String?) -> [Action] {
        let open = phase == .connecting || phase == .live
        guard let w else {
            guard phase != .idle else { return [] }
            phase = .idle
            gen += 1
            return open ? [.disconnect] : []
        }
        if w == win && phase != .idle { return [] }
        let clear = w != win
        win = w
        gen += 1
        phase = .connecting
        return (open ? [.disconnect] : []) + [.connect(win: w, gen: gen, clear: clear)]
    }

    mutating func received(gen g: Int, refusal: Bool = false) -> Data {
        guard g == gen, phase == .connecting || phase == .live else { return .ignore }
        if phase == .live { return .more }
        if refusal { return .note }
        phase = .live
        return .first
    }

    mutating func closed(gen g: Int) -> [Action] {
        guard g == gen, phase == .connecting || phase == .live else { return [] }
        phase = .waiting
        return [.retry(gen: g, after: Self.retryDelay)]
    }

    mutating func retryDue(gen g: Int, reachable: Bool) -> [Action] {
        guard g == gen, phase == .waiting, let w = win else { return [] }
        guard reachable else { phase = .idle; return [] }
        gen += 1
        phase = .connecting
        return [.connect(win: w, gen: gen, clear: false)]
    }
}

final class RemoteTerminalHost: NSObject, TerminalViewDelegate {
    static let shared = RemoteTerminalHost()

    let view: TerminalView
    private var link = RemoteTermLink()
    private var socket: URLSessionWebSocketTask?
    private var sentSize: (cols: Int, rows: Int)?
    var onPhase: (() -> Void)?
    var reachable: (String) -> Bool = { _ in false }

    var phase: RemoteTermLink.Phase { link.phase }
    var win: String? { link.win }

    override init() {
        view = TerminalView(frame: NSRect(x: 0, y: 0, width: 800, height: 500))
        super.init()
        view.terminalDelegate = self
        TerminalLook.apply(view)
        view.setAccessibilityIdentifier("detail.remoteTerminal")
    }

    func want(_ w: String?) { run(link.want(w)) }

    private func run(_ actions: [RemoteTermLink.Action]) {
        let before = link.phase
        for a in actions {
            switch a {
            case .disconnect:
                socket?.cancel(with: .normalClosure, reason: nil)
                socket = nil
                sentSize = nil
            case .connect(let w, let g, let clear):
                if clear { reset() }
                connect(w, gen: g)
            case .retry(let g, let after):
                DispatchQueue.main.asyncAfter(deadline: .now() + after) { [weak self] in
                    guard let self else { return }
                    let w = self.link.win ?? ""
                    self.run(self.link.retryDue(gen: g, reachable: self.reachable(w)))
                }
            }
        }
        if link.phase != before { onPhase?() }
    }

    private func reset() {
        view.getTerminal().resetToInitialState()
        view.needsDisplay = true
    }

    private func connect(_ w: String, gen g: Int) {
        socket?.cancel(with: .normalClosure, reason: nil)
        view.superview?.layoutSubtreeIfNeeded()
        let t = view.getTerminal()
        var req = URLRequest(url: TerminalSource.url(base: Backend.shared.base, win: w, cols: t.cols, rows: t.rows))
        req.setValue(Backend.shared.origin, forHTTPHeaderField: "Origin")
        let task = URLSession.shared.webSocketTask(with: req)
        task.maximumMessageSize = 16 << 20
        socket = task
        sentSize = (t.cols, t.rows)
        task.resume()
        receive(task, gen: g)
    }

    private func receive(_ task: URLSessionWebSocketTask, gen g: Int) {
        task.receive { [weak self] result in
            DispatchQueue.main.async {
                guard let self else { return }
                switch result {
                case .failure:
                    if self.socket === task { self.socket = nil; self.sentSize = nil }
                    self.run(self.link.closed(gen: g))
                case .success(let msg):
                    let text: String
                    switch msg {
                    case .string(let s): text = s
                    case .data(let d): text = String(decoding: d, as: UTF8.self)
                    @unknown default: text = ""
                    }
                    let before = self.link.phase
                    switch self.link.received(gen: g, refusal: TerminalSource.isRefusal(text)) {
                    case .ignore: return
                    case .first: self.reset(); self.view.feed(text: text)
                    case .more, .note: self.view.feed(text: text)
                    }
                    if self.link.phase != before { self.onPhase?() }
                    self.receive(task, gen: g)
                }
            }
        }
    }

    private func sendText(_ s: String) {
        guard let socket, link.phase == .connecting || link.phase == .live else { return }
        socket.send(.string(s)) { _ in }
    }

    func send(source: TerminalView, data: ArraySlice<UInt8>) {
        sendText(String(decoding: data, as: UTF8.self))
    }

    func sizeChanged(source: TerminalView, newCols: Int, newRows: Int) {
        guard socket != nil, !view.isHiddenOrHasHiddenAncestor, sentSize.map({ $0 != (newCols, newRows) }) ?? true else { return }
        sentSize = (newCols, newRows)
        sendText(TerminalSource.resize(cols: newCols, rows: newRows))
    }

    func clipboardCopy(source: TerminalView, content: Data) {
        guard let s = String(data: content, encoding: .utf8) else { return }
        Instance.pasteboard.clearContents()
        Instance.pasteboard.setString(s, forType: .string)
    }

    func clipboardRead(source: TerminalView) -> Data? { nil }

    func requestOpenLink(source: TerminalView, link: String, params: [String: String]) {
        guard TerminalSource.opensLink(link), let u = URL(string: link) else { return }
        NSWorkspace.shared.open(u)
    }

    func setTerminalTitle(source: TerminalView, title: String) {}
    func hostCurrentDirectoryUpdate(source: TerminalView, directory: String?) {}
    func scrolled(source: TerminalView, position: Double) {}
    func rangeChanged(source: TerminalView, startY: Int, endY: Int) {}
}
