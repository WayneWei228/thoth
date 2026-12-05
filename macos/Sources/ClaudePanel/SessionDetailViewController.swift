import AppKit
import WebKit

final class SessionDetailViewController: NSViewController, NSTextFieldDelegate {
    private var sessionId: String?
    private let dot = StatusDot()
    private let nameField = NSTextField(string: "")
    private var moreBtn: ActionButton!
    private let pill = Pill()
    private let agentBadge = Pill()
    private let pathLabel = label("", .body, color: Theme.Text.secondary)
    private var resumeBtn: ActionButton!
    private var stopBtn: ActionButton!
    private var closeBtn = NSView()
    private lazy var choiceBar = ChoiceBar { [weak self] n in
        guard let self, let id = self.sessionId else { return }
        Backend.shared.post("choose", ["id": id, "n": n])
        self.view.window?.makeFirstResponder(self.composer.text)
    }
    private let notice = NSView()
    private let noticeLabel = label("", .body, lines: 4)
    private let termHolder = NSView()
    private var composer: ComposerBox!
    private let modeBar = ComposerModeBar()
    private let chatNav = ChatWebDelegate()
    private lazy var chat: WKWebView = {
        let cfg = WKWebViewConfiguration()
        cfg.userContentController.add(ChatBridge(), name: "panel")
        let web = WKWebView(frame: .zero, configuration: cfg)
        web.navigationDelegate = chatNav
        web.uiDelegate = chatNav
        return web
    }()
    private var aboveComposer: NSLayoutConstraint!
    private var toBottom: NSLayoutConstraint!
    private lazy var changesView: WKWebView = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
    private let modeSwitch = NSSegmentedControl(labels: ["Chat", "Terminal", "Changes"], trackingMode: .selectOne, target: nil, action: nil)
    private var chatWin: String?
    private var changesWin: String?
    private var displayedMode = -1

    override func loadView() {
        let root = NSView()

        let header = NSView()
        header.translatesAutoresizingMaskIntoConstraints = false
        nameField.isBordered = false
        nameField.drawsBackground = false
        nameField.isEditable = false
        nameField.font = Theme.font(.title, .semibold)
        nameField.delegate = self
        nameField.translatesAutoresizingMaskIntoConstraints = false
        nameField.setAccessibilityIdentifier("detail.name")
        nameField.lineBreakMode = .byTruncatingTail
        nameField.setContentCompressionResistancePriority(.defaultLow - 1, for: .horizontal)
        pathLabel.setContentCompressionResistancePriority(.defaultLow - 2, for: .horizontal)
        pathLabel.lineBreakMode = .byTruncatingMiddle
        pathLabel.setAccessibilityIdentifier("detail.meta")
        pill.setAccessibilityIdentifier("detail.state")
        agentBadge.setMuted("Codex")
        agentBadge.toolTip = "Runs the Codex CLI"
        agentBadge.isHidden = true
        agentBadge.setAccessibilityIdentifier("detail.agent")
        let pills = NSStackView(views: [pill, agentBadge])
        pills.spacing = Theme.Space.s
        pills.translatesAutoresizingMaskIntoConstraints = false
        let dbl = NSClickGestureRecognizer(target: self, action: #selector(startRename))
        dbl.numberOfClicksRequired = 2
        nameField.addGestureRecognizer(dbl)
        NotificationCenter.default.addObserver(forName: SessionMenu.renameNote, object: nil, queue: .main) { [weak self] n in
            guard let self, let id = n.object as? String, id == self.sessionId else { return }
            DispatchQueue.main.async { self.startRename() }
        }
        resumeBtn = ActionButton("Resume", symbol: "play.fill", prominent: true) { [weak self] in self?.resume() }
        stopBtn = ActionButton("Stop", symbol: "stop.fill") { [weak self] in
            if let id = self?.sessionId { Backend.shared.post("interrupt", ["id": id]) }
        }
        moreBtn = ActionButton("", symbol: "ellipsis.circle") { [weak self] in self?.showMore() }
        moreBtn.toolTip = "More actions"
        moreBtn.setAccessibilityLabel("More actions")
        moreBtn.setAccessibilityIdentifier("detail.more")
        let close = ActionButton("", symbol: "xmark.circle") { [weak self] in
            if let s = self?.current { SessionMenu.close(s) }
        }
        close.toolTip = "Close session"
        close.setAccessibilityLabel("Close session")
        closeBtn = close
        resumeBtn.setAccessibilityIdentifier("detail.resume")
        stopBtn.setAccessibilityIdentifier("detail.stop")
        close.setAccessibilityIdentifier("detail.close")
        modeSwitch.selectedSegment = UserDefaults.standard.integer(forKey: "detail.mode")
        modeSwitch.target = self
        modeSwitch.action = #selector(modeChanged)
        modeSwitch.setAccessibilityIdentifier("detail.mode")
        modeSwitch.setToolTip("Chat view or the raw terminal", forSegment: 0)
        modeSwitch.setToolTip("The code this session added, removed and changed", forSegment: 2)
        let actions = NSStackView(views: [modeSwitch, resumeBtn, stopBtn, moreBtn, close])
        actions.spacing = Theme.Space.s
        actions.setCustomSpacing(Theme.Space.xl, after: moreBtn)
        actions.translatesAutoresizingMaskIntoConstraints = false
        actions.setContentCompressionResistancePriority(.required, for: .horizontal)
        [dot, nameField, pills, pathLabel, actions].forEach { header.addSubview($0) }
        NSLayoutConstraint.activate([
            dot.leadingAnchor.constraint(equalTo: header.leadingAnchor, constant: 20),
            dot.centerYAnchor.constraint(equalTo: nameField.centerYAnchor),
            nameField.leadingAnchor.constraint(equalTo: dot.trailingAnchor, constant: 10),
            nameField.topAnchor.constraint(equalTo: header.topAnchor, constant: 38),
            nameField.widthAnchor.constraint(greaterThanOrEqualToConstant: 60),
            pills.leadingAnchor.constraint(equalTo: nameField.trailingAnchor, constant: Theme.Space.s),
            pills.centerYAnchor.constraint(equalTo: nameField.centerYAnchor),
            pills.trailingAnchor.constraint(lessThanOrEqualTo: actions.leadingAnchor, constant: -Theme.Space.m),
            pathLabel.leadingAnchor.constraint(equalTo: nameField.leadingAnchor, constant: 2),
            pathLabel.topAnchor.constraint(equalTo: nameField.bottomAnchor, constant: 2),
            pathLabel.trailingAnchor.constraint(lessThanOrEqualTo: actions.leadingAnchor, constant: -12),
            pathLabel.bottomAnchor.constraint(equalTo: header.bottomAnchor, constant: -10),
            actions.trailingAnchor.constraint(equalTo: header.trailingAnchor, constant: -20),
            actions.centerYAnchor.constraint(equalTo: nameField.centerYAnchor, constant: 8),
        ])

        notice.wantsLayer = true
        notice.layer?.backgroundColor = Theme.amber.withAlphaComponent(0.12).cgColor
        notice.translatesAutoresizingMaskIntoConstraints = false
        notice.addSubview(noticeLabel)
        NSLayoutConstraint.activate([
            noticeLabel.leadingAnchor.constraint(equalTo: notice.leadingAnchor, constant: 20),
            noticeLabel.trailingAnchor.constraint(equalTo: notice.trailingAnchor, constant: -20),
            noticeLabel.topAnchor.constraint(equalTo: notice.topAnchor, constant: 9),
            noticeLabel.bottomAnchor.constraint(equalTo: notice.bottomAnchor, constant: -9),
        ])

        termHolder.wantsLayer = true
        termHolder.layer?.backgroundColor = Theme.terminalBG.cgColor
        termHolder.translatesAutoresizingMaskIntoConstraints = false
        termHolder.setContentHuggingPriority(.defaultLow, for: .vertical)

        composer = ComposerBox(placeholder: Self.placeholder("Claude"), fontSize: 14, idPrefix: "detail.composer") { [weak self] t, files in
            guard let id = self?.sessionId else { return }
            Backend.shared.send("send", ["id": id, "text": t, "attachments": files], fail: { message in
                self?.composer.restoreFailed(t, files: files, key: SessionDetailViewController.draftKey(id))
                Toast.show("\(message). Your message is back in the box.")
            }) { _ in
                self?.chat.evaluateJavaScript("window.pollNow && pollNow()")
            }
        }
        composer.minHeight = 36
        NotificationCenter.default.addObserver(forName: ChatBridge.editQueued, object: nil, queue: .main) { [weak self] n in
            guard let self, let win = n.userInfo?["win"] as? String, let t = n.userInfo?["text"] as? String else { return }
            let files = n.userInfo?["files"] as? [String] ?? []
            self.composer.restoreFailed(t, files: files, key: Self.draftKey(win))
        }
        notice.setAccessibilityIdentifier("detail.notice")
        composer.maxHeight = 140

        chat.setValue(false, forKey: "drawsBackground")
        chat.translatesAutoresizingMaskIntoConstraints = false
        chat.setAccessibilityIdentifier("detail.chat")
        termHolder.addSubview(chat)
        NSLayoutConstraint.activate([
            chat.leadingAnchor.constraint(equalTo: termHolder.leadingAnchor),
            chat.trailingAnchor.constraint(equalTo: termHolder.trailingAnchor),
            chat.topAnchor.constraint(equalTo: termHolder.topAnchor),
            chat.bottomAnchor.constraint(equalTo: termHolder.bottomAnchor),
        ])
        changesView.setValue(false, forKey: "drawsBackground")
        changesView.translatesAutoresizingMaskIntoConstraints = false
        changesView.setAccessibilityIdentifier("detail.changes")
        changesView.isHidden = true
        termHolder.addSubview(changesView)
        NSLayoutConstraint.activate([
            changesView.leadingAnchor.constraint(equalTo: termHolder.leadingAnchor),
            changesView.trailingAnchor.constraint(equalTo: termHolder.trailingAnchor),
            changesView.topAnchor.constraint(equalTo: termHolder.topAnchor),
            changesView.bottomAnchor.constraint(equalTo: termHolder.bottomAnchor),
        ])
        let column = NSStackView(views: [header, notice, termHolder, choiceBar])
        column.orientation = .vertical
        column.spacing = 0
        column.alignment = .leading
        column.translatesAutoresizingMaskIntoConstraints = false
        root.addSubview(column)
        root.addSubview(composer)
        aboveComposer = column.bottomAnchor.constraint(equalTo: composer.topAnchor, constant: -10)
        toBottom = column.bottomAnchor.constraint(equalTo: root.bottomAnchor)
        for v in [header, notice, termHolder, choiceBar] { v.widthAnchor.constraint(equalTo: column.widthAnchor).isActive = true }
        choiceBar.cap(to: root)
        NSLayoutConstraint.activate([
            column.topAnchor.constraint(equalTo: root.topAnchor),
            column.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            column.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            aboveComposer,
            composer.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 16),
            composer.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -16),
            composer.bottomAnchor.constraint(equalTo: root.bottomAnchor, constant: -12),
        ])
        view = root
    }

    var current: Session? { Backend.shared.session(sessionId) }

    private static func draftKey(_ id: String) -> String {
        if let s = Backend.shared.session(id), !s.sid.isEmpty { return "sid.\(s.sid)" }
        return id
    }

    func load(_ id: String, focus: Bool = true) {
        _ = view
        if sessionId != id { choiceBar.clear() }
        sessionId = id
        attachTerminal()
        if current?.isRemote != true { TerminalHost.shared.show(id) }
        composer.draftKey = Self.draftKey(id)
        if chatWin != id {
            chatWin = id
            let u = Backend.shared.base.appendingPathComponent("chat.html")
            var c = URLComponents(url: u, resolvingAgainstBaseURL: false)!
            c.queryItems = [URLQueryItem(name: "win", value: id)] + (Theme.web ? [URLQueryItem(name: "look", value: "website")] : [])
            chatNav.load(c.url!, in: chat)
        }
        applyMode(focus: focus)
        reload()
    }

    func focusInput() {
        guard isViewLoaded else { return }
        switch InputFocus.target(mode: mode, composerShown: !composer.isHidden) {
        case .composer: view.window?.makeFirstResponder(composer.text)
        case .terminal: view.window?.makeFirstResponder(termView)
        case .changes: view.window?.makeFirstResponder(changesView)
        case .none: break
        }
    }

    @objc func findInConversation(_ sender: Any?) {
        if mode != 0 {
            modeSwitch.selectedSegment = 0
            modeChanged()
        }
        view.window?.makeFirstResponder(chat)
        chat.evaluateJavaScript("window.openFind && openFind()")
    }

    @objc private func modeChanged() {
        UserDefaults.standard.set(modeSwitch.selectedSegment, forKey: "detail.mode")
        applyMode(focus: true)
    }

    private static func placeholder(_ agent: String) -> String { "Message \(agent)…  (paste or drop images and files)" }

    private var modes: [Int] {
        guard let s = current else { return DetailModes.all }
        return DetailModes.modes(s, peer: DetailModes.peer(of: s, in: Backend.shared.peers))
    }
    private var mode: Int { DetailModes.shown(remembered: modeSwitch.selectedSegment, modes: modes) }
    private var chatMode: Bool { mode == 0 }
    private var remote: Bool { current?.isRemote == true }
    private var termView: NSView { remote ? RemoteTerminalHost.shared.view : TerminalHost.shared.view }

    override func viewWillAppear() {
        super.viewWillAppear()
        updateRemoteTerm()
    }

    override func viewDidDisappear() {
        super.viewDidDisappear()
        RemoteTerminalHost.shared.want(nil)
    }

    private func applyMode(focus: Bool) {
        let mode = self.mode
        displayedMode = mode
        chat.isHidden = mode != 0
        changesView.isHidden = mode != 2
        TerminalHost.shared.view.isHidden = mode != 1 || remote
        RemoteTerminalHost.shared.view.isHidden = mode != 1 || !remote
        termHolder.layer?.backgroundColor = mode == 1 ? Theme.terminalBG.cgColor : NSColor.clear.cgColor
        if mode == 2 { loadChanges() }
        updateRemoteTerm()
        reload()
        updateComposer()
        if focus { focusInput() }
    }

    private func updateRemoteTerm() {
        guard isViewLoaded else { return }
        let shown = view.window != nil && remote && mode == 1
        RemoteTerminalHost.shared.want(shown ? sessionId : nil)
    }

    private func loadChanges() {
        guard let id = sessionId else { return }
        if changesWin == id {
            changesView.evaluateJavaScript("window.reloadChanges && reloadChanges()")
            return
        }
        changesWin = id
        let u = Backend.shared.base.appendingPathComponent("changes.html")
        var c = URLComponents(url: u, resolvingAgainstBaseURL: false)!
        c.queryItems = [URLQueryItem(name: "win", value: id)] + (Theme.web ? [URLQueryItem(name: "look", value: "website")] : [])
        changesView.load(URLRequest(url: c.url!))
    }

    private func updateComposer() {
        let show = chatMode && (current?.running ?? false) && current?.isOffline != true
        composer.isHidden = !show
        let modes = show && (current.map(ComposerModes.offered) ?? false)
        composer.setAccessory(modes ? modeBar : nil)
        if modes, let s = current { modeBar.show(s) }
        if show { toBottom.isActive = false; aboveComposer.isActive = true } else { aboveComposer.isActive = false; toBottom.isActive = true }
    }

    private func attachTerminal() {
        let host = RemoteTerminalHost.shared
        if host.onPhase == nil {
            host.onPhase = { [weak self] in self?.reload() }
            host.reachable = { win in
                guard let s = Backend.shared.session(win) else { return false }
                return DetailModes.modes(s, peer: DetailModes.peer(of: s, in: Backend.shared.peers)).contains(1)
            }
        }
        for t in [TerminalHost.shared.view, host.view] as [NSView] where t.superview !== termHolder {
            t.removeFromSuperview()
            termHolder.addSubview(t)
            NSLayoutConstraint.activate([
                t.leadingAnchor.constraint(equalTo: termHolder.leadingAnchor, constant: 10),
                t.trailingAnchor.constraint(equalTo: termHolder.trailingAnchor, constant: -4),
                t.topAnchor.constraint(equalTo: termHolder.topAnchor, constant: 6),
                t.bottomAnchor.constraint(equalTo: termHolder.bottomAnchor, constant: -4),
            ])
        }
    }

    func reload() {
        guard isViewLoaded, let s = current else { return }
        if let id = sessionId { composer.moveDraft(to: Self.draftKey(id)) }
        dot.state = s.sessionState
        if !nameField.isEditable { nameField.stringValue = s.name }
        pill.set(s.sessionState)
        agentBadge.isHidden = !s.isOtherAgent
        if s.isOtherAgent {
            agentBadge.setMuted(s.agentName)
            agentBadge.toolTip = "Runs \(Agents.tool(s.agentId))"
        }
        let ph = Self.placeholder(s.agentName)
        if composer.text.placeholder != ph { composer.text.placeholder = ph }
        nameField.toolTip = s.name + "\nDouble-click to rename"
        nameField.setAccessibilityValue(s.name)
        let meta = Self.meta(s)
        pathLabel.stringValue = meta
        pathLabel.toolTip = meta
        pathLabel.setAccessibilityValue(meta)
        modeSwitch.isHidden = modes.count == 1
        moreBtn.isHidden = Self.moreItems(s).isEmpty
        closeBtn.isHidden = s.isOffline && !s.isPending
        if mode != displayedMode { applyMode(focus: false) }
        resumeBtn.isHidden = s.running || s.isOffline || s.isPending
        resumeBtn.title = s.sid.isEmpty ? "Start" : "Resume"
        stopBtn.isHidden = s.sessionState != .working || s.isOffline
        updateComposer()

        let needs = s.sessionState == .needs
        choiceBar.isHidden = !ChoiceBar.shows(needs: needs, options: s.options, chatMode: chatMode, offline: s.isOffline)
        if needs && !s.options.isEmpty { choiceBar.show(question: s.question, options: s.options, agent: s.agentName) } else { choiceBar.clear() }

        let termWaits = s.isRemote && mode == 1 && RemoteTerminalHost.shared.win == s.id && RemoteTerminalHost.shared.phase == .waiting
        if termWaits, let d = s.device {
            noticeLabel.stringValue = "The terminal of \(d) is not connected now. Thoth connects again by itself."
            notice.isHidden = false
        } else if s.isOffline, let d = s.device {
            noticeLabel.stringValue = "\(d) does not answer now (asleep, off, or no network). This is the last state it sent. Thoth connects again by itself."
            notice.isHidden = false
            return
        } else {
            stateNotice(s)
        }
        if s.isRemote, let f = s.fetch {
            let line = f.text(s.device ?? "the other computer")
            noticeLabel.stringValue = notice.isHidden ? line : line + "\n" + noticeLabel.stringValue
            notice.isHidden = false
        }
    }

    private func stateNotice(_ s: Session) {
        switch s.sessionState {
        case .preparing:
            noticeLabel.stringValue = "Thoth is copying this project to \(s.device ?? "the other computer") (a new worktree, a clone, or a copy of this folder). The session starts there by itself and shows here. Close it to cancel."
            notice.isHidden = false
        case .failed:
            noticeLabel.stringValue = "The session did not start on \(s.device ?? "the other computer"): \(s.last)\nClose it to remove this row."
            notice.isHidden = false
        case .elsewhere:
            noticeLabel.stringValue = "This conversation is open in another window (VS Code or a terminal). Click Resume to move it here: the other copy is closed and the conversation continues in the panel. A message sent here does the same."
            notice.isHidden = false
        case .stopped where !(s.folderBlocked ?? "").isEmpty:
            noticeLabel.stringValue = s.folderBlocked ?? ""
            notice.isHidden = false
        case .stopped:
            noticeLabel.stringValue = s.sid.isEmpty ? "\(s.agentName) is not running here. Click Start." : "\(s.agentName) is not running here. Click Resume to continue this conversation."
            notice.isHidden = false
        default:
            notice.isHidden = true
        }
    }

    private func resume() {
        guard let s = current else { return }
        if s.sessionState == .elsewhere {
            let a = NSAlert()
            a.messageText = "Move this conversation here?"
            a.informativeText = "It is open in another window. That copy will be closed (its history is kept) and the conversation continues in the panel."
            a.addButton(withTitle: "Move Here")
            a.addButton(withTitle: "Cancel")
            if a.runModal() != .alertFirstButtonReturn { return }
        }
        Backend.shared.post("start", ["id": s.id])
    }

    static func meta(_ s: Session) -> String {
        let place = s.device.map { s.folder.isEmpty ? "on \($0)" : "on \($0)  ·  \(s.folder)" } ?? shortPath(s.folder)
        let parts = [s.title ?? "", place, s.branch.isEmpty ? "" : "⎇ \(s.branch)"].filter { !$0.isEmpty }
        return parts.joined(separator: "  ·  ")
    }

    static func moreItems(_ s: Session) -> [String] {
        var r: [String] = []
        if !s.isPending { r.append("Rename…") }
        if !s.isRemote { r += ["Show in Finder", "Open in VS Code"] }
        if s.canFetch { r.append(s.isFetching ? "Cancel Fetch" : "Fetch Result") }
        return r
    }

    private func showMore() {
        guard let s = current else { return }
        let m = NSMenu()
        for t in Self.moreItems(s) {
            m.addItem(ClosureMenuItem(title: t) { [weak self] in
                switch t {
                case "Rename…": self?.startRename()
                case "Show in Finder": Backend.shared.post("reveal", ["folder": s.folder])
                case "Open in VS Code": Backend.shared.post("reveal", ["folder": s.folder, "app": "code"])
                default: SessionMenu.fetch(s)
                }
            })
        }
        m.popUp(positioning: nil, at: NSPoint(x: 0, y: moreBtn.bounds.height + 4), in: moreBtn)
    }

    @objc private func startRename() {
        guard current?.isPending == false else { return }
        nameField.isEditable = true
        nameField.isBordered = true
        nameField.drawsBackground = true
        view.window?.makeFirstResponder(nameField)
        nameField.currentEditor()?.selectAll(nil)
    }

    func controlTextDidEndEditing(_ obj: Notification) {
        guard nameField.isEditable else { return }
        nameField.isEditable = false
        nameField.isBordered = false
        nameField.drawsBackground = false
        let movement = (obj.userInfo?["NSTextMovement"] as? Int) ?? 0
        let n = nameField.stringValue.trimmingCharacters(in: .whitespaces)
        if let s = current {
            if movement == NSTextMovement.cancel.rawValue || n.isEmpty { nameField.stringValue = s.name; return }
            if n != s.name {
                let kept = SessionMenu.keptName(n)
                nameField.stringValue = kept
                let note = kept == n ? "Renamed to “\(n)”" : "Renamed to “\(kept)”: names keep \(SessionMenu.maxName) characters"
                Backend.shared.send("rename", ["id": s.id, "name": n], fail: { [weak self] msg in
                    self?.nameField.stringValue = s.name
                    Toast.error(msg)
                }) { _ in Toast.show(note) }
            }
        }
        view.window?.makeFirstResponder(termView)
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy sel: Selector) -> Bool {
        if sel == #selector(NSResponder.cancelOperation(_:)) {
            nameField.stringValue = current?.name ?? ""
            view.window?.makeFirstResponder(nil)
            return true
        }
        return false
    }
}


final class ChatBridge: NSObject, WKScriptMessageHandler {
    static let editQueued = Notification.Name("panel.editQueued")
    func userContentController(_ uc: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin, base = Backend.shared.base
        guard message.frameInfo.isMainFrame, origin.protocol == base.scheme, origin.host == base.host,
              origin.port == base.port ?? 0 else { return }
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "editQueued":
            guard let win = body["win"] as? String, let text = body["text"] as? String else { return }
            let files = ((body["files"] as? String)?.data(using: .utf8)).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String] } ?? []
            NotificationCenter.default.post(name: Self.editQueued, object: nil, userInfo: ["win": win, "text": text, "files": files])
        case "copy":
            guard let text = body["text"] as? String else { return }
            Instance.pasteboard.clearContents()
            Instance.pasteboard.setString(text, forType: .string)
        case "openFile":
            guard let p = body["path"] as? String else { return }
            let u = URL(fileURLWithPath: p).standardizedFileURL
            if u.path.hasPrefix(Attachments.dir.standardizedFileURL.path + "/"), FileManager.default.fileExists(atPath: u.path) {
                NSWorkspace.shared.open(u)
            } else { Toast.show("Only attached files can be opened here") }
        case "openSent":
            guard let win = body["win"] as? String, let p = body["path"] as? String else { return }
            if let s = Backend.shared.session(win), let d = s.device { Toast.show("This file is on \(d)"); return }
            struct Checked: Decodable { let path: String; let open: Bool }
            Backend.shared.get("api/file", query: ["win": win, "path": p, "check": "1"], as: Checked.self) { r in
                guard let r else { Toast.show("Could not open the file"); return }
                let u = URL(fileURLWithPath: r.path)
                let v = try? u.resourceValues(forKeys: [.isRegularFileKey, .isPackageKey])
                guard v?.isRegularFile == true, v?.isPackage != true else { Toast.show("Could not open the file"); return }
                if r.open { NSWorkspace.shared.open(u) } else { NSWorkspace.shared.activateFileViewerSelecting([u]) }
            }
        case "saveImage":
            guard let src = body["src"] as? String else { return }
            ChatBridge.saveImage(src: src, name: body["name"] as? String)
        default:
            break
        }
    }

    static func saveImage(src: String, name: String?) {
        let local = Backend.shared.base.absoluteString
        let finish: (Data?, String) -> Void = { data, ext in
            DispatchQueue.main.async {
                guard let data, !data.isEmpty else { Toast.show("Could not save the image"); return }
                let downloads = Instance.downloads
                var base = (name.map { ($0 as NSString).deletingPathExtension } ?? "").trimmingCharacters(in: .whitespaces)
                if base.isEmpty || base == "image" { base = "claude-panel-image-\(Int(Date().timeIntervalSince1970))" }
                var url = downloads.appendingPathComponent(base).appendingPathExtension(ext)
                var i = 2
                while FileManager.default.fileExists(atPath: url.path) {
                    url = downloads.appendingPathComponent("\(base) \(i)").appendingPathExtension(ext); i += 1
                }
                do { try data.write(to: url); Toast.show("Saved to Downloads: \(url.lastPathComponent)") } catch { Toast.show("Could not save the image") }
            }
        }
        if src.hasPrefix("data:"), let comma = src.firstIndex(of: ",") {
            let header = String(src[..<comma])
            let ext = header.split(separator: "/").last?.split(separator: ";").first.map(String.init)?.replacingOccurrences(of: "jpeg", with: "jpg") ?? "png"
            finish(Data(base64Encoded: String(src[src.index(after: comma)...])), ext)
        } else if src.hasPrefix(local), let u = URL(string: src) {
            URLSession.shared.dataTask(with: u) { data, resp, _ in
                let type = (resp as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Type") ?? "image/png"
                finish((resp as? HTTPURLResponse)?.statusCode == 200 ? data : nil,
                       type.split(separator: "/").last.map(String.init)?.replacingOccurrences(of: "jpeg", with: "jpg") ?? "png")
            }.resume()
        } else {
            Toast.show("Only images from this conversation can be saved")
        }
    }
}
