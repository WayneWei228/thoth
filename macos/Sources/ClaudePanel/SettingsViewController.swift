import AppKit
import UserNotifications

struct SettingsInfo: Decodable, Equatable {
    struct Section: Decodable, Equatable { let id: String; let title: String }
    struct Confirm: Decodable, Equatable { let title: String; let text: String; let button: String }
    struct Action: Decodable, Equatable {
        let id: String
        let title: String
        var prominent: Bool? = nil
        var confirm: Confirm? = nil
        var ask: Ask? = nil
    }
    struct Secret: Decodable, Equatable { let placeholder: String }
    struct Ask: Decodable, Equatable {
        let title: String
        let text: String
        let placeholder: String
        let button: String
        var secret: Secret? = nil
    }
    struct Speech: Decodable, Equatable { let title: String; let detail: String; let actions: [Action] }
    struct Computer: Decodable, Equatable { let name: String; let os: String; let detail: String; let on: Bool }
    struct Line: Decodable, Equatable { let title: String; let detail: String }
    struct Recovery: Decodable, Equatable {
        let state: String
        let title: String
        let detail: String
        let showsKey: Bool
        var command: String? = nil
        var keyId: String? = nil
        let actions: [Action]
    }
    let sections: [Section]
    let computers: [Computer]
    let computerActions: [Action]
    let brain: Line
    let brainActions: [Action]
    let recovery: Recovery?
    let local: String
    let approvals: String
    var agents: [AgentLine]? = nil
    var agentsNote: String? = nil
    var speech: Speech? = nil
    struct AgentLine: Decodable, Equatable {
        let title: String
        let detail: String
        var actions: [Action]? = nil
    }
}

final class SettingsViewController: NSViewController {
    private let stack = NSStackView()
    private var cards: [Theme.Look: LookCard] = [:]
    private var noticeBoxes: [String: NSButton] = [:]
    private let noticeStatus = WrappingLabel(wrappingLabelWithString: "")
    private let openSystem = NSButton(title: "Open System Settings", target: nil, action: nil)
    private let computersBox = NSStackView()
    private let brainBox = NSStackView()
    private let thisBox = NSStackView()
    private let updatesBox = NSStackView()
    private let speechBox = NSStackView()
    private var info: SettingsInfo?
    private var peersKey = ""
    private var key: (id: String, key: String)?
    private var timer: Timer?

    override func loadView() {
        let root = NSView()
        let title = label("Settings", .title, weight: .semibold)
        title.setAccessibilityIdentifier("settings.title")
        let sub = label("Everything Thoth lets you change: how it looks, your computers and the brain.", .body, color: .secondaryLabelColor)
        let scroll = NSScrollView()
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.translatesAutoresizingMaskIntoConstraints = false
        let doc = FlippedView()
        doc.translatesAutoresizingMaskIntoConstraints = false
        scroll.documentView = doc
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = Theme.Space.s
        stack.translatesAutoresizingMaskIntoConstraints = false
        doc.addSubview(stack)
        [title, sub, scroll].forEach { root.addSubview($0) }
        NSLayoutConstraint.activate([
            title.topAnchor.constraint(equalTo: root.topAnchor, constant: 44),
            title.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 32),
            sub.topAnchor.constraint(equalTo: title.bottomAnchor, constant: 4),
            sub.leadingAnchor.constraint(equalTo: title.leadingAnchor),
            sub.trailingAnchor.constraint(lessThanOrEqualTo: root.trailingAnchor, constant: -32),
            scroll.topAnchor.constraint(equalTo: sub.bottomAnchor, constant: 18),
            scroll.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            scroll.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            doc.leadingAnchor.constraint(equalTo: scroll.contentView.leadingAnchor),
            doc.topAnchor.constraint(equalTo: scroll.contentView.topAnchor),
            doc.widthAnchor.constraint(equalTo: scroll.contentView.widthAnchor),
            stack.topAnchor.constraint(equalTo: doc.topAnchor, constant: 6),
            stack.leadingAnchor.constraint(equalTo: doc.leadingAnchor, constant: 32),
            stack.trailingAnchor.constraint(lessThanOrEqualTo: doc.trailingAnchor, constant: -32),
            stack.widthAnchor.constraint(lessThanOrEqualToConstant: 720),
            stack.bottomAnchor.constraint(equalTo: doc.bottomAnchor, constant: -32),
        ])
        let wide = stack.widthAnchor.constraint(equalTo: doc.widthAnchor, constant: -64)
        wide.priority = .belowPageFill
        wide.isActive = true
        view = root
        build()
    }

    @discardableResult
    private func header(_ text: String, _ sub: String) -> NSTextField {
        let t = label(text, .headline, weight: .semibold)
        let s = label(sub, .body, color: .secondaryLabelColor, lines: 0)
        if stack.arrangedSubviews.count > 0, let last = stack.arrangedSubviews.last { stack.setCustomSpacing(Theme.Space.l * 2, after: last) }
        stack.addArrangedSubview(t)
        stack.addArrangedSubview(s)
        s.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
        stack.setCustomSpacing(Theme.Space.m, after: s)
        return t
    }

    private func add(_ v: NSView) {
        stack.addArrangedSubview(v)
        v.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
    }

    private func vertical(_ v: NSStackView) {
        v.orientation = .vertical
        v.alignment = .leading
        v.spacing = Theme.Space.s
        v.translatesAutoresizingMaskIntoConstraints = false
    }

    private func build() {
        header("Computers", "The computers that send their sessions to your brain.")
            .setAccessibilityIdentifier("settings.section.computers")
        for b in [computersBox, updatesBox, brainBox, thisBox, speechBox] { vertical(b) }
        add(computersBox)
        add(updatesBox)
        header("The brain", "Where the sessions of all your computers are collected.")
            .setAccessibilityIdentifier("settings.section.brain")
        add(brainBox)
        header("This computer", "How your decisions are confirmed on this computer, and its coding agents.")
            .setAccessibilityIdentifier("settings.section.thisComputer")
        add(thisBox)
        header("Dictation", "Where what you dictate is turned into text.")
            .setAccessibilityIdentifier("settings.section.speech")
        add(speechBox)

        header("Appearance", "How Thoth looks. It changes at once; your sessions keep running.")
            .setAccessibilityIdentifier("settings.section.appearance")
        let original = LookCard(look: .original, title: "Original", detail: "System colours. Follows light and dark mode.")
        original.setAccessibilityIdentifier("settings.look.original")
        let website = LookCard(look: .website, title: "Website", detail: "Ink on paper, like the Thoth website. Light only.")
        website.setAccessibilityIdentifier("settings.look.website")
        cards = [.original: original, .website: website]
        for c in [original, website] { c.onPick = { [weak self] look in self?.pick(look) } }
        let row = NSStackView(views: [original, website])
        row.spacing = Theme.Space.l
        row.distribution = .fillEqually
        row.translatesAutoresizingMaskIntoConstraints = false
        add(row)

        header("Notifications", "Thoth tells you through macOS notifications. You can answer a question or reply from the notification.")
            .setAccessibilityIdentifier("settings.section.notifications")
        for (key, text) in [(NoticePrefs.needsKey, "When a session needs you"),
                            (NoticePrefs.doneKey, "When a session is done"),
                            (NoticePrefs.soundKey, "Play a sound"),
                            (NoticePrefs.badgeKey, "Show the number of sessions that need you on the Dock icon")] {
            let b = NSButton(checkboxWithTitle: text, target: self, action: #selector(noticeToggled(_:)))
            b.identifier = NSUserInterfaceItemIdentifier(key)
            noticeBoxes[key] = b
            stack.addArrangedSubview(b)
        }
        noticeBoxes[NoticePrefs.needsKey]?.setAccessibilityIdentifier("settings.notices.needs")
        noticeBoxes[NoticePrefs.doneKey]?.setAccessibilityIdentifier("settings.notices.done")
        noticeBoxes[NoticePrefs.soundKey]?.setAccessibilityIdentifier("settings.notices.sound")
        noticeBoxes[NoticePrefs.badgeKey]?.setAccessibilityIdentifier("settings.notices.badge")
        noticeStatus.textColor = .secondaryLabelColor
        noticeStatus.setAccessibilityIdentifier("settings.notices.status")
        openSystem.target = self
        openSystem.action = #selector(openNotificationSettings)
        openSystem.bezelStyle = .rounded
        openSystem.setAccessibilityIdentifier("settings.notices.openSystem")
        let statusRow = NSStackView(views: [noticeStatus, openSystem])
        statusRow.alignment = .firstBaseline
        statusRow.spacing = Theme.Space.s
        add(statusRow)

        computersBox.addArrangedSubview(label("Loading…", .body, color: .secondaryLabelColor))
        refreshLocal()
    }

    func reload() {
        _ = view
        refreshLocal()
        fetch()
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] t in
            guard let self, self.view.window != nil, AppDelegate.shared?.window?.page == .settings else { t.invalidate(); return }
            self.fetch()
        }
    }

    override func viewDidDisappear() {
        super.viewDidDisappear()
        timer?.invalidate()
        timer = nil
    }

    deinit { timer?.invalidate() }

    func refreshLocal() {
        guard isViewLoaded else { return }
        for (look, card) in cards { card.selected = look == Theme.look }
        for (key, b) in noticeBoxes {
            let on: Bool
            switch key {
            case NoticePrefs.needsKey: on = NoticePrefs.needs
            case NoticePrefs.doneKey: on = NoticePrefs.done
            case NoticePrefs.soundKey: on = NoticePrefs.sound
            default: on = NoticePrefs.badge
            }
            b.state = on ? .on : .off
        }
        refreshNoticeStatus()
        refreshUpdates()
    }

    private func fetch() {
        Backend.shared.get("api/settings", as: SettingsInfo.self) { [weak self] v in
            guard let self, let v else { return }
            if v != self.info { self.info = v; self.render(v); return }
            if v.recovery?.showsKey == true, self.key == nil { self.fetchKey(v.recovery?.keyId ?? "") }
        }
    }

    func refreshUpdates() {
        guard isViewLoaded else { return }
        let all = Backend.shared.peers
        let peers = all.filter { $0.canUpdate || $0.update == "updating" }
        let k = peers.map { "\($0.device)\($0.update ?? "")\($0.online)\($0.progress ?? "")" }.joined(separator: "|")
        if k == peersKey { return }
        peersKey = k
        updatesBox.arrangedSubviews.forEach { $0.removeFromSuperview() }
        for p in peers {
            if p.update == "updating" {
                let step = label("\(p.device): \(p.progress ?? "updating…")", .body, color: .secondaryLabelColor)
                step.setAccessibilityIdentifier("settings.updating.\(p.device)")
                updatesBox.addArrangedSubview(step)
                continue
            }
            let text = label("\(p.device) runs an older Thoth\(p.online ? "" : " (offline: it updates when it is back)").", .body, color: .secondaryLabelColor)
            let b = ActionButton(p.update == "failed" ? "Retry Update" : "Update \(p.device)") {
                Backend.shared.post("updateHelper", ["device": p.device, "updateId": SessionMenu.newFetchId()])
            }
            b.setAccessibilityIdentifier("settings.update.\(p.device)")
            let row = NSStackView(views: [text, b])
            row.spacing = Theme.Space.s
            updatesBox.addArrangedSubview(row)
        }
        let many = PeerInfo.updateAllCount(all)
        if many > 0 {
            let b = ActionButton("Update All (\(many))") { Backend.shared.post("updateAll", [:]) }
            b.setAccessibilityIdentifier("settings.updateAll")
            updatesBox.addArrangedSubview(b)
        }
    }

    private func button(_ a: SettingsInfo.Action) -> NSButton {
        let b = ActionButton(a.title, prominent: a.prominent == true) { [weak self] in self?.run(a) }
        switch a.id {
        case "computer.add": b.setAccessibilityIdentifier("settings.computer.add")
        case "setup.open": b.setAccessibilityIdentifier("settings.setup.open")
        case "speech.set": b.setAccessibilityIdentifier("settings.speech.set")
        case "speech.clear": b.setAccessibilityIdentifier("settings.speech.clear")
        case "recovery.make": b.setAccessibilityIdentifier("settings.recovery.make")
        case "recovery.copy": b.setAccessibilityIdentifier("settings.recovery.copy")
        case "recovery.copyCommand": b.setAccessibilityIdentifier("settings.recovery.copyCommand")
        case "recovery.saved": b.setAccessibilityIdentifier("settings.recovery.saved")
        case "recovery.cancel": b.setAccessibilityIdentifier("settings.recovery.cancel")
        case "recovery.replace": b.setAccessibilityIdentifier("settings.recovery.replace")
        default: break
        }
        return b
    }

    private func buttons(_ list: [SettingsInfo.Action]) -> NSStackView {
        let row = NSStackView(views: list.map(button))
        row.spacing = Theme.Space.s
        return row
    }

    private func card(_ views: [NSView]) -> CardView {
        let c = CardView()
        let inner = NSStackView(views: views)
        vertical(inner)
        inner.spacing = Theme.Space.xs
        c.addSubview(inner)
        NSLayoutConstraint.activate([
            inner.topAnchor.constraint(equalTo: c.topAnchor, constant: 12),
            inner.leadingAnchor.constraint(equalTo: c.leadingAnchor, constant: 14),
            inner.trailingAnchor.constraint(equalTo: c.trailingAnchor, constant: -14),
            inner.bottomAnchor.constraint(equalTo: c.bottomAnchor, constant: -12),
        ])
        for v in views where v is WrappingLabel { v.widthAnchor.constraint(equalTo: inner.widthAnchor).isActive = true }
        return c
    }

    private func put(_ card: NSView, in box: NSStackView) {
        box.addArrangedSubview(card)
        card.widthAnchor.constraint(equalTo: box.widthAnchor).isActive = true
    }

    private func line(_ title: String, _ detail: String) -> (NSTextField, NSTextField) {
        (label(title, .body, weight: .semibold), label(detail, .body, color: .secondaryLabelColor, lines: 0))
    }

    private func mono(_ text: String) -> NSTextField {
        let l = WrappingLabel(wrappingLabelWithString: text)
        l.font = .monospacedSystemFont(ofSize: 13, weight: .medium)
        l.isSelectable = true
        l.translatesAutoresizingMaskIntoConstraints = false
        return l
    }

    private func render(_ v: SettingsInfo) {
        computersBox.arrangedSubviews.forEach { $0.removeFromSuperview() }
        var rows: [NSView] = []
        for c in v.computers {
            let dot = NSView()
            dot.wantsLayer = true
            dot.layer?.cornerRadius = 4
            dot.layer?.backgroundColor = (c.on ? NSColor.systemGreen : NSColor.tertiaryLabelColor).cgColor
            dot.translatesAutoresizingMaskIntoConstraints = false
            dot.widthAnchor.constraint(equalToConstant: 8).isActive = true
            dot.heightAnchor.constraint(equalToConstant: 8).isActive = true
            let name = label(c.name, .body, weight: .semibold)
            let detail = label(c.detail, .body, color: .secondaryLabelColor)
            detail.setAccessibilityIdentifier("settings.computer.\(c.name)")
            let row = NSStackView(views: [dot, name, detail])
            row.spacing = Theme.Space.s
            row.alignment = .centerY
            rows.append(row)
        }
        if rows.isEmpty { rows.append(label("No computer is connected yet.", .body, color: .secondaryLabelColor)) }
        let list = card(rows)
        list.setAccessibilityIdentifier("settings.computers")
        put(list, in: computersBox)
        computersBox.addArrangedSubview(buttons(v.computerActions))

        brainBox.arrangedSubviews.forEach { $0.removeFromSuperview() }
        let (bt, bd) = line(v.brain.title, v.brain.detail)
        bt.setAccessibilityIdentifier("settings.brain")
        bd.setAccessibilityIdentifier("settings.brain.detail")
        put(card([bt, bd, buttons(v.brainActions)]), in: brainBox)
        if let r = v.recovery {
            let (rt, rd) = line(r.title, r.detail)
            rt.setAccessibilityIdentifier("settings.recovery")
            rd.setAccessibilityIdentifier("settings.recovery.detail")
            var views: [NSView] = [rt, rd]
            if r.showsKey {
                let want = r.keyId ?? ""
                if key?.id != want { key = nil; fetchKey(want) }
                let k = mono(key?.key ?? "…")
                k.setAccessibilityIdentifier("settings.recovery.key")
                views.append(k)
            } else { key = nil }
            if let cmd = r.command, !cmd.isEmpty {
                let c = mono(cmd)
                c.setAccessibilityIdentifier("settings.recovery.command")
                views.append(c)
            }
            if !r.actions.isEmpty { views.append(buttons(r.actions)) }
            put(card(views), in: brainBox)
        }

        thisBox.arrangedSubviews.forEach { $0.removeFromSuperview() }
        let (lt, ld) = line(v.local.isEmpty ? "This computer" : v.local, v.approvals)
        lt.setAccessibilityIdentifier("settings.local")
        ld.setAccessibilityIdentifier("settings.local.detail")
        put(card([lt, ld]), in: thisBox)
        let agents = v.agents ?? []
        if !agents.isEmpty {
            var views: [NSView] = []
            if let note = v.agentsNote, !note.isEmpty {
                let n = label(note, .body, color: .secondaryLabelColor, lines: 0)
                n.setAccessibilityIdentifier("settings.agents.note")
                views.append(n)
            }
            for (i, a) in agents.enumerated() {
                let (t, d) = line(a.title, a.detail)
                t.setAccessibilityIdentifier("settings.agent.\(i)")
                d.setAccessibilityIdentifier("settings.agent.\(i).detail")
                views += [t, d]
                if let acts = a.actions, !acts.isEmpty { views.append(buttons(acts)) }
            }
            let c = card(views)
            c.setAccessibilityIdentifier("settings.agents")
            put(c, in: thisBox)
        }
        renderSpeech(v.speech)
    }

    private func renderSpeech(_ s: SettingsInfo.Speech?) {
        speechBox.arrangedSubviews.forEach { $0.removeFromSuperview() }
        guard let s else { return }
        let (t, d) = line(s.title, s.detail)
        t.setAccessibilityIdentifier("settings.speech")
        d.setAccessibilityIdentifier("settings.speech.detail")
        put(card([t, d, buttons(s.actions)]), in: speechBox)
    }

    private func fetchKey(_ id: String) {
        Backend.shared.post("setupRecoveryKey") { [weak self] r in
            guard let self, let k = r["key"] as? String, !k.isEmpty, (r["id"] as? String) == id else { return }
            self.key = (id, k)
            if let v = self.info { self.render(v) }
        }
    }

    private func run(_ a: SettingsInfo.Action) {
        if let q = a.ask {
            guard let w = view.window else { return }
            let alert = NSAlert()
            alert.messageText = q.title
            alert.informativeText = q.text
            let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 300, height: 24))
            field.placeholderString = q.placeholder
            field.setAccessibilityIdentifier("settings.ask.field")
            var hidden: NSSecureTextField?
            if let s = q.secret {
                let h = NSSecureTextField(frame: NSRect(x: 0, y: 0, width: 300, height: 24))
                h.placeholderString = s.placeholder
                h.setAccessibilityIdentifier("settings.ask.secret")
                field.frame.origin.y = 32
                let box = NSView(frame: NSRect(x: 0, y: 0, width: 300, height: 56))
                box.addSubview(field)
                box.addSubview(h)
                field.nextKeyView = h
                alert.accessoryView = box
                hidden = h
            } else {
                alert.accessoryView = field
            }
            alert.addButton(withTitle: q.button)
            alert.addButton(withTitle: "Cancel")
            alert.window.initialFirstResponder = field
            alert.beginSheetModal(for: w) { [weak self] r in
                let text = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
                let secret = hidden?.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                if r == .alertFirstButtonReturn, !text.isEmpty { self?.perform(a.id, text: text, secret: secret) }
            }
            return
        }
        if let c = a.confirm {
            guard let w = view.window else { return }
            let alert = NSAlert()
            alert.messageText = c.title
            alert.informativeText = c.text
            alert.addButton(withTitle: c.button)
            alert.addButton(withTitle: "Cancel")
            alert.beginSheetModal(for: w) { [weak self] r in if r == .alertFirstButtonReturn { self?.perform(a.id) } }
            return
        }
        perform(a.id)
    }

    private func copy(_ text: String, secret: Bool = false) {
        let pb = Instance.pasteboard
        pb.clearContents()
        pb.setString(text, forType: .string)
        if secret {
            pb.setString("", forType: NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType"))
            pb.setString("", forType: NSPasteboard.PasteboardType("org.nspasteboard.TransientType"))
            let count = pb.changeCount
            DispatchQueue.main.asyncAfter(deadline: .now() + 60) { if pb.changeCount == count { pb.clearContents() } }
        }
        Toast.show(secret ? "Copied. The clipboard is cleared in a minute." : "Copied")
    }

    private func perform(_ id: String, text: String = "", secret: String = "") {
        let after: ([String: Any]) -> Void = { [weak self] _ in self?.info = nil; self?.fetch() }
        let fail: (String) -> Void = { [weak self] message in
            self?.info = nil
            self?.fetch()
            guard let w = self?.view.window else { return }
            let a = NSAlert()
            a.messageText = "That did not work"
            a.informativeText = message
            a.beginSheetModal(for: w)
        }
        switch id {
        case "computer.add":
            let names = info?.computers.map(\.name) ?? []
            presentAsSheet(AddDeviceController(taken: names) { [weak self] in self?.info = nil; self?.fetch() })
        case "setup.open": AppDelegate.shared.window.show(.setup)
        case "brain.join":
            Backend.shared.send("setupCloudConnect", ["link": text], fail: fail) { r in
                after(r)
                Toast.show("This computer joined the brain")
            }
        case "brain.leave":
            Backend.shared.send("leaveBrain", [:], fail: fail) { [weak self] r in
                after(r)
                let note = r["note"] as? String ?? ""
                if note.isEmpty { Toast.show("This computer left the brain") }
                else if let w = self?.view.window {
                    let a = NSAlert()
                    a.messageText = "This computer left the brain"
                    a.informativeText = note
                    a.beginSheetModal(for: w)
                }
            }
        case "speech.set":
            Backend.shared.send("speechSet", ["url": text, "token": secret], fail: fail) { r in
                after(r)
                Toast.show("The speech server is saved")
                SpeechSettings.shared.refresh()
            }
        case "speech.clear":
            Backend.shared.send("speechClear", [:], fail: fail) { r in
                after(r)
                Toast.show("The speech server is removed")
                SpeechSettings.shared.refresh()
            }
        case "recovery.make": Backend.shared.send("setupRecoveryMake", [:], fail: fail, done: after)
        case "recovery.replace": Backend.shared.send("setupRecoveryMake", ["replace": true], fail: fail, done: after)
        case "recovery.saved": Backend.shared.send("setupRecoverySaved", [:], fail: fail, done: after)
        case "recovery.cancel": Backend.shared.send("setupRecoveryCancel", [:], fail: fail, done: after)
        case "recovery.copy": if let k = key?.key { copy(k, secret: true) }
        case "recovery.copyCommand": if let c = info?.recovery?.command { copy(c) }
        default: Backend.shared.send("settingsAction", ["id": id], fail: fail, done: after)
        }
    }

    private func pick(_ look: Theme.Look) {
        AppDelegate.shared.setLook(look)
    }

    @objc private func noticeToggled(_ b: NSButton) {
        guard let key = b.identifier?.rawValue else { return }
        NoticePrefs.set(key, b.state == .on)
        AppDelegate.shared?.noticePrefsChanged()
    }

    private func refreshNoticeStatus() {
        guard Bundle.main.bundleIdentifier != nil, Bundle.main.bundleURL.pathExtension == "app", !Instance.isTest else {
            noticeStatus.stringValue = "A test instance shows no notifications."
            openSystem.isHidden = true
            return
        }
        UNUserNotificationCenter.current().getNotificationSettings { st in
            DispatchQueue.main.async {
                let text = NoticeStatus.text(authorized: st.authorizationStatus == .authorized || st.authorizationStatus == .provisional,
                                             denied: st.authorizationStatus == .denied, alertsOff: st.alertStyle == .none)
                self.noticeStatus.stringValue = text.message
                self.openSystem.isHidden = !text.showButton
            }
        }
    }

    @objc private func openNotificationSettings() {
        let id = Bundle.main.bundleIdentifier ?? ""
        if let url = URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=\(id)") {
            NSWorkspace.shared.open(url)
        }
    }
}

final class SetupPageController: NSViewController {
    private let host = SetupWebHost()
    private let problem = label("", .body, color: .secondaryLabelColor, lines: 0)

    override func loadView() {
        let root = NSView()
        let back = ActionButton("Settings", symbol: "chevron.left") { AppDelegate.shared.window.show(.settings) }
        back.setAccessibilityIdentifier("setupPage.back")
        let web = host.web
        web.translatesAutoresizingMaskIntoConstraints = false
        problem.isHidden = true
        [back, web, problem].forEach { root.addSubview($0) }
        NSLayoutConstraint.activate([
            back.topAnchor.constraint(equalTo: root.topAnchor, constant: 40),
            back.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 24),
            web.topAnchor.constraint(equalTo: back.bottomAnchor, constant: 8),
            web.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            web.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            problem.topAnchor.constraint(equalTo: back.bottomAnchor, constant: 16),
            problem.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 32),
            problem.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -32),
        ])
        host.onDone = { AppDelegate.shared.window.show(.settings) }
        host.onFail = { [weak self] error in
            self?.problem.stringValue = "The setup page did not load: \(error.localizedDescription)"
            self?.problem.isHidden = false
            self?.host.web.isHidden = true
        }
        view = root
    }

    func load() {
        _ = view
        problem.isHidden = true
        host.web.isHidden = false
        host.load()
    }
}

final class LookCard: NSView {
    let look: Theme.Look
    var onPick: ((Theme.Look) -> Void)?
    var selected = false { didSet { needsDisplay = true; setAccessibilityValue(selected ? "selected" : "") } }
    private let title: String, detail: String

    init(look: Theme.Look, title: String, detail: String) {
        self.look = look; self.title = title; self.detail = detail
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false
        heightAnchor.constraint(equalToConstant: 180).isActive = true
        setAccessibilityRole(.radioButton)
        setAccessibilityLabel(title)
    }
    required init?(coder: NSCoder) { fatalError() }

    override var isFlipped: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) { onPick?(look) }
    override func accessibilityPerformPress() -> Bool { onPick?(look); return true }

    override func draw(_ dirtyRect: NSRect) {
        let r = bounds.insetBy(dx: 1.5, dy: 1.5)
        let frame = NSBezierPath(roundedRect: r, xRadius: 10, yRadius: 10)
        NSColor.controlBackgroundColor.setFill(); frame.fill()
        (selected ? NSColor.controlAccentColor : NSColor.separatorColor).setStroke()
        frame.lineWidth = selected ? 3 : 1; frame.stroke()

        let pic = NSRect(x: 14, y: 14, width: r.width - 26, height: 96)
        let web = look == .website
        let paper = web ? Theme.hex(0xF1ECE2) : NSColor.windowBackgroundColor
        let side = web ? Theme.hex(0xE8E2D5) : NSColor.underPageBackgroundColor
        let ink = web ? Theme.hex(0x1B1A17) : NSColor.labelColor
        let win = NSBezierPath(roundedRect: pic, xRadius: 6, yRadius: 6)
        paper.setFill(); win.fill()
        NSGraphicsContext.saveGraphicsState(); win.addClip()
        side.setFill(); NSRect(x: pic.minX, y: pic.minY, width: pic.width * 0.3, height: pic.height).fill()
        let lights: [NSColor] = web ? [Theme.hex(0xE4472F), Theme.hex(0xF2A93B), Theme.hex(0x3DA56A)] : [.systemRed, .systemOrange, .systemGreen]
        for (i, c) in lights.enumerated() {
            let d = NSBezierPath(ovalIn: NSRect(x: pic.minX + 10, y: pic.minY + 30 + CGFloat(i) * 16, width: 8, height: 8))
            c.setFill(); d.fill()
            if web { ink.setStroke(); d.lineWidth = 1; d.stroke() }
            ink.withAlphaComponent(0.35).setFill()
            NSRect(x: pic.minX + 23, y: pic.minY + 32 + CGFloat(i) * 16, width: pic.width * 0.3 - 30, height: 4).fill()
        }
        let titleAttrs: [NSAttributedString.Key: Any] = [.font: web ? Theme.serif(17) : Theme.font(.body, .semibold), .foregroundColor: ink]
        ("All Sessions" as NSString).draw(at: NSPoint(x: pic.minX + pic.width * 0.36, y: pic.minY + 10), withAttributes: titleAttrs)
        let card = NSRect(x: pic.minX + pic.width * 0.36, y: pic.minY + 40, width: pic.width * 0.56, height: 40)
        let cp = NSBezierPath(roundedRect: card, xRadius: web ? 7 : 6, yRadius: web ? 7 : 6)
        if web {
            Theme.hex(0x1B1A17).withAlphaComponent(0.12).setFill()
            NSBezierPath(roundedRect: card.offsetBy(dx: 3, dy: 3), xRadius: 7, yRadius: 7).fill()
        }
        (web ? Theme.hex(0xFBF8F1) : NSColor.controlBackgroundColor).setFill(); cp.fill()
        (web ? ink : NSColor.separatorColor).setStroke(); cp.lineWidth = web ? 1.5 : 1; cp.stroke()
        NSGraphicsContext.restoreGraphicsState()
        NSColor.separatorColor.setStroke(); win.lineWidth = 1; win.stroke()

        let t: [NSAttributedString.Key: Any] = [.font: Theme.font(.body, .semibold), .foregroundColor: NSColor.labelColor]
        (title as NSString).draw(at: NSPoint(x: 14, y: pic.maxY + 10), withAttributes: t)
        let style = NSMutableParagraphStyle(); style.lineBreakMode = .byWordWrapping
        let d: [NSAttributedString.Key: Any] = [.font: Theme.font(.caption), .foregroundColor: NSColor.secondaryLabelColor, .paragraphStyle: style]
        (detail as NSString).draw(in: NSRect(x: 14, y: pic.maxY + 29, width: r.width - 26, height: 32), withAttributes: d)
    }
}
