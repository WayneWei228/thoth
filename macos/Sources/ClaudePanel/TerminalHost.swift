import AppKit
import SwiftTerm

final class TerminalHost: NSObject, LocalProcessTerminalViewDelegate {
    static let shared = TerminalHost()

    let view: LocalProcessTerminalView
    private let viewSession = "ccview-native-\(ProcessInfo.processInfo.processIdentifier)"
    private var started = false
    private(set) var current: String?

    static var tmuxPath: String {
        for p in [NSHomeDirectory() + "/.local/bin/tmux", "/opt/homebrew/bin/tmux", "/usr/local/bin/tmux", "/usr/bin/tmux"]
        where FileManager.default.isExecutableFile(atPath: p) { return p }
        return "tmux"
    }

    override init() {
        view = LocalProcessTerminalView(frame: NSRect(x: 0, y: 0, width: 800, height: 500))
        super.init()
        view.processDelegate = self
        TerminalLook.apply(view)
        view.setAccessibilityIdentifier("detail.terminal")
    }

    func show(_ id: String) {
        current = id
        if !started { launch(first: id); return }
        Self.tmux(["select-window", "-t", "\(viewSession):\(id)"])
    }

    private func launch(first id: String) {
        started = true
        var env = ProcessInfo.processInfo.environment
        env["TERM"] = "xterm-256color"
        env["LANG"] = env["LANG"] ?? "en_US.UTF-8"
        env["PATH"] = NSHomeDirectory() + "/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:" + (env["PATH"] ?? "")
        let envList = env.map { "\($0.key)=\($0.value)" }
        Self.tmux(["kill-session", "-t", viewSession])
        view.startProcess(executable: Self.tmuxPath, args: Instance.tmuxArgs + [
            "new-session", "-t", "cc", "-s", viewSession, ";",
            "set-option", "-t", viewSession, "destroy-unattached", "on", ";",
            "set-option", "-t", viewSession, "status", "off", ";",
            "set-option", "-t", viewSession, "mouse", "on", ";",
            "select-window", "-t", "\(viewSession):\(id)",
        ], environment: envList, execName: nil)
    }

    func stop() {
        Self.tmux(["kill-session", "-t", viewSession])
    }

    @discardableResult
    static func tmux(_ args: [String]) -> String {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: tmuxPath)
        p.arguments = Instance.tmuxArgs + args
        let out = Pipe()
        p.standardOutput = out
        p.standardError = Pipe()
        try? p.run()
        p.waitUntilExit()
        return String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
    }

    func sizeChanged(source: LocalProcessTerminalView, newCols: Int, newRows: Int) {}
    func setTerminalTitle(source: LocalProcessTerminalView, title: String) {}
    func hostCurrentDirectoryUpdate(source: TerminalView, directory: String?) {}
    func processTerminated(source: TerminalView, exitCode: Int32?) {
        started = false
        if let id = current, Backend.shared.session(id) != nil {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in self?.show(id) }
        }
    }
}
