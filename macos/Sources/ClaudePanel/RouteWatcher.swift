import AppKit

struct RouteJumps {
    private var waiting: Set<String> = []
    mutating func sent(_ rid: String, onHome: Bool = true) { if onHome { waiting.insert(rid) } }
    mutating func done(_ rid: String) { waiting.remove(rid) }
    mutating func leftHome() { waiting = [] }
    func waits(_ rid: String) -> Bool { waiting.contains(rid) }
    static func decided(_ r: Route, exists: (String) -> Bool) -> String? {
        guard let t = r.target, r.decided != nil, exists(t) else { return nil }
        return t
    }
    func settled(_ r: Route, exists: (String) -> Bool, name: (String) -> String?) -> String? {
        guard !waits(r.id), let t = Self.decided(r, exists: exists) else { return nil }
        return "→ \(r.targetName ?? name(t) ?? "session"): \(r.reason ?? "")"
    }
    func next(in routes: [Route], exists: (String) -> Bool) -> (route: Route, target: String)? {
        for r in routes where waits(r.id) {
            if let t = Self.decided(r, exists: exists) { return (r, t) }
        }
        return nil
    }
}

final class RouteWatcher {
    static let shared = RouteWatcher()
    private struct Request { let text: String; let files: [String]; var retry: (() -> Void)? = nil }
    private var mine: [String: Request] = [:]
    private var jumps = RouteJumps()
    private var started = false

    func start() {
        guard !started else { return }
        started = true
        Backend.shared.onChange.append { [weak self] in self?.check() }
    }

    func send(_ text: String, _ files: [String]) {
        Backend.shared.send("route", ["text": text, "attachments": files], fail: { [weak self] error in
            self?.failed(text: text, files: files, error: error)
        }) { [weak self] r in
            guard let rid = r["routeId"] as? String else {
                self?.failed(text: text, files: files, error: r["error"] as? String ?? "The server did not take the request")
                return
            }
            self?.mine[rid] = Request(text: text, files: files)
            self?.sentFromHome(rid)
            Toast.show("Finding the right session…")
            self?.check()
        }
    }

    func sendCommand(_ text: String, _ files: [String], target: String?, agent: String? = nil, name: String) {
        let again: () -> Void = { [weak self] in self?.sendCommand(text, files, target: target, agent: agent, name: name) }
        var body: [String: Any] = ["text": text, "attachments": files]
        if let target { body["target"] = target } else if let agent { body["agent"] = agent }
        Backend.shared.send("command", body, fail: { [weak self] error in
            self?.failed(text: text, files: files, error: error, retry: again)
        }) { [weak self] r in
            guard let rid = r["routeId"] as? String else {
                self?.failed(text: text, files: files, error: r["error"] as? String ?? "The server did not take the command", retry: again)
                return
            }
            let made = target == nil ? r["id"] as? String : nil
            let retry: () -> Void = { [weak self] in
                if let made, let s = Backend.shared.session(made) {
                    self?.sendCommand(text, files, target: made, name: s.name)
                } else {
                    again()
                }
            }
            self?.mine[rid] = Request(text: text, files: files, retry: retry)
            self?.sentFromHome(rid)
            Toast.show("Sending to \(name)…")
            self?.check()
        }
    }

    func jumpNow(_ routes: [Route]) -> (route: Route, target: String)? {
        guard let j = jumps.next(in: routes, exists: { Backend.shared.session($0) != nil }) else { return nil }
        mine[j.route.id] = nil
        jumps.done(j.route.id)
        return j
    }

    func leftHome() { jumps.leftHome() }

    private func sentFromHome(_ rid: String) {
        jumps.sent(rid, onHome: AppDelegate.shared?.window?.page == .home)
    }

    private func check() {
        for (rid, req) in mine {
            guard let r = Backend.shared.routes.first(where: { $0.id == rid }) else { continue }
            if r.status == "error" || r.status == "ask" || r.status == "split" { jumps.done(rid) }
            if r.status == "error" {
                mine[rid] = nil
                failed(text: req.text, files: req.files, error: r.error ?? "Unknown error", retry: req.retry)
            } else if r.status == "ask" {
                mine[rid] = nil
                Toast.show("Which session? Choose on Home.")
            } else if r.status == "split" {
                mine[rid] = nil
                Toast.show("Split into \(r.tasks?.count ?? 0) tasks. See Home.")
            } else if let text = jumps.settled(r, exists: { Backend.shared.session($0) != nil }, name: { Backend.shared.session($0)?.name }) {
                mine[rid] = nil
                Toast.show(text)
            }
        }
    }

    private func failed(text: String, files: [String], error: String, retry: (() -> Void)? = nil) {
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "Your request was not sent"
        let shown = text.count > 300 ? String(text.prefix(300)) + "…" : text
        alert.informativeText = "\(shown)\n\nError: \(error)"
        alert.addButton(withTitle: "Try Again")
        alert.addButton(withTitle: "Edit")
        alert.addButton(withTitle: "Close")
        alert.buttons[0].setAccessibilityIdentifier("route.failed.retry")
        alert.buttons[1].setAccessibilityIdentifier("route.failed.edit")
        alert.window.setAccessibilityIdentifier("route.failed")
        let handle: (NSApplication.ModalResponse) -> Void = { [weak self] resp in
            switch resp {
            case .alertFirstButtonReturn: if let retry { retry() } else { self?.send(text, files) }
            case .alertSecondButtonReturn:
                let w = AppDelegate.shared.window
                w?.show(.home)
                w?.home.restore(text, files)
            default: break
            }
        }
        if let win = AppDelegate.shared.window?.window, win.attachedSheet == nil {
            alert.beginSheetModal(for: win, completionHandler: handle)
        } else {
            handle(alert.runModal())
        }
    }
}
