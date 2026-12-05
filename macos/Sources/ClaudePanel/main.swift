import AppKit
import UserNotifications

final class AppDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    static var shared: AppDelegate!
    var window: MainWindowController!
    private var prevKeys: [String: String] = [:]

    func applicationDidFinishLaunching(_ notification: Notification) {
        AppDelegate.shared = self
        buildMenu()
        Backend.shared.start()
        window = MainWindowController()
        setUpNotifications()
        TestDriver.start()
        Backend.shared.onChange.append { [weak self] in self?.notifyChanges() }
        RouteWatcher.shared.start()
        launchGate(deadline: Date().addingTimeInterval(30), started: Date())
        if Instance.background { listenForVerifyPaste() }
    }

    private func listenForVerifyPaste() {
        DistributedNotificationCenter.default().addObserver(
            self, selector: #selector(verifyPaste),
            name: Notification.Name((Bundle.main.bundleIdentifier ?? "") + ".verify.paste"),
            object: nil, suspensionBehavior: .deliverImmediately)
    }

    @objc private func verifyPaste() {
        func find(_ v: NSView) -> ComposerTextView? {
            if let t = v as? ComposerTextView, t.accessibilityIdentifier() == "detail.composer.input", !t.isHiddenOrHasHiddenAncestor { return t }
            for s in v.subviews { if let t = find(s) { return t } }
            return nil
        }
        for w in NSApp.windows where w.isVisible {
            if let root = w.contentView, let t = find(root) {
                w.makeFirstResponder(t)
                t.paste(nil)
                return
            }
        }
    }

    let setup = SetupWindowController()
    private var gateDone = false

    static let setupSeenKey = "setupDoneSeen"

    private func launchGate(deadline: Date, started: Date) {
        if UserDefaults.standard.bool(forKey: Self.setupSeenKey) && !gateDone {
            gateDone = true
            showMain()
            Backend.shared.fetchSetupDone { [weak self] done in
                if done == false { UserDefaults.standard.set(false, forKey: Self.setupSeenKey); self?.showSetup() }
            }
            return
        }
        Backend.shared.fetchSetupDone { [weak self] done in
            guard let self, !self.gateDone else { return }
            if let done {
                self.gateDone = true
                if done { UserDefaults.standard.set(true, forKey: Self.setupSeenKey); self.showMain() } else { self.showSetup() }
                return
            }
            if Date() > deadline {
                self.gateDone = true
                self.showSetup()
                return
            }
            if Date().timeIntervalSince(started) > 1.5, !self.setup.window!.isVisible { self.showSetup() }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in self?.launchGate(deadline: deadline, started: started) }
        }
    }

    private func showMain() {
        window.showWindow(nil)
        Instance.activate()
    }

    func showSetup() {
        setup.onFinished = { [weak self] in
            self?.gateDone = true
            Backend.shared.fetchSetupDone { done in if done == true { UserDefaults.standard.set(true, forKey: AppDelegate.setupSeenKey) } }
            self?.showMain()
        }
        setup.present()
    }


    private func setupFirst() -> Bool {
        guard let w = setup.window, w.isVisible || w.isMiniaturized else { return false }
        if w.isMiniaturized { w.deminiaturize(nil) }
        setup.showWindow(nil)
        Instance.activate()
        return true
    }

    func showSettings() {
        if setupFirst() { return }
        guard gateDone else { NSSound.beep(); return }
        Instance.activate()
        window.showWindow(nil)
        window.show(.settings)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func setLook(_ look: Theme.Look) {
        guard look != Theme.look else { return }
        UserDefaults.standard.set(look.rawValue, forKey: Theme.lookKey)
        NSApp.appearance = look == .website ? NSAppearance(named: .aqua) : nil
        guard let old = window else { return }
        let page = old.page, visible = old.window?.isVisible ?? false
        old.window?.saveFrame(usingName: "ClaudePanelMain")
        old.window?.setFrameAutosaveName("")
        old.window?.orderOut(nil)
        window = MainWindowController()
        window.show(page)
        if visible { window.showWindow(nil) }
        old.close()
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        for url in urls where url.scheme == Instance.urlScheme {
            let id = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/")).removingPercentEncoding ?? ""
            guard url.host == "session", id.hasPrefix("@") else { continue }
            Instance.activate()
            window?.showWindow(nil)
            openWhenKnown(id, tries: 40)
        }
    }

    private func openWhenKnown(_ id: String, tries: Int) {
        if Backend.shared.session(id) != nil { window.show(.session(id)); return }
        guard tries > 0 else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in self?.openWhenKnown(id, tries: tries - 1) }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag { if setup.window?.isVisible == true { setup.showWindow(nil) } else if gateDone { window.showWindow(nil) } }
        return true
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard !Closing.quitNow else { return .terminateNow }
        var replied = false
        let reply = { DispatchQueue.main.async { if !replied { replied = true; NSApp.reply(toApplicationShouldTerminate: true) } } }
        Closing.flush(done: reply)
        DispatchQueue.main.asyncAfter(deadline: .now() + 2, execute: reply)
        return .terminateLater
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        noticesMayBeStale()
    }

    func applicationWillTerminate(_ notification: Notification) {
        TerminalHost.shared.stop()
    }

    private var notificationsAvailable: Bool { Bundle.main.bundleIdentifier != nil && !Instance.isTest }
    private var categories: [String: UNNotificationCategory] = [:]
    private var categoryOrder: [String] = []
    private var deliveredNeeds: Set<String> = []
    private var lastAtTurnStart: [String: String] = [:]
    private var pendingDone: [String: Date] = [:]
    private var doneCheck = false

    private func setUpNotifications() {
        guard notificationsAvailable else { return }
        let c = UNUserNotificationCenter.current()
        c.delegate = self
        c.requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
    }

    private var looking: Bool {
        let w = window?.window
        return NSApp.isActive && w?.isVisible == true && w?.isMiniaturized == false && (w?.isKeyWindow == true || w?.isMainWindow == true)
    }

    private var openSession: String? {
        if case .session(let id) = window?.page { return id }
        return nil
    }

    private func notifyChanges() {
        guard window != nil else { return }
        let open = openSession, look = looking
        let list = Backend.shared.sessions.map(\.shown)
        for s in list {
            let prev = prevKeys[s.id]
            prevKeys[s.id] = NoticeRule.key(s)
            if s.state == "working" && prev != "working" { lastAtTurnStart[s.id] = s.last }
            if s.state != "idle" { pendingDone[s.id] = nil }
            var n = NoticeRule.notice(s, prev: prev, agent: s.agentName)
            if n?.needs == false { pendingDone[s.id] = Date(); n = nil }
            if let since = pendingDone[s.id], s.state == "idle" {
                guard NoticeRule.doneReady(last: s.last, atTurnStart: lastAtTurnStart[s.id], waited: Date().timeIntervalSince(since)) else {
                    if !doneCheck {
                        doneCheck = true
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in self?.doneCheck = false; self?.notifyChanges() }
                    }
                    continue
                }
                pendingDone[s.id] = nil
                n = NoticeRule.notice(s, prev: "working", agent: s.agentName)
            }
            guard let n, NoticePrefs.wants(n) else { continue }
            if NoticeRule.place(looking: look, openSession: open, id: s.id) == .system { post(n, agent: s.agentName) }
        }
        takeBackStale(list, looking: look, openSession: open)
        updateBadge(list)
    }

    func noticesMayBeStale() {
        let list = Backend.shared.sessions.map(\.shown)
        takeBackStale(list, looking: looking, openSession: openSession)
    }

    private func takeBackStale(_ list: [Session], looking: Bool, openSession: String?) {
        let gone = deliveredNeeds.filter { id in
            NoticeRule.takeBack(state: list.first { $0.id == id }?.state, looking: looking, openSession: openSession, id: id)
        }
        guard !gone.isEmpty else { return }
        deliveredNeeds.subtract(gone)
        for id in gone { testLog("takeBack", NoticeRule.Notice(id: id, title: "", body: "", needs: true)) }
        guard notificationsAvailable else { return }
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: gone.map(SystemNotice.identifier))
    }

    private func updateBadge(_ list: [Session]) {
        let label = NoticePrefs.badge ? NoticeRule.badge(list) : nil
        if NSApp.dockTile.badgeLabel != label { NSApp.dockTile.badgeLabel = label }
    }

    func noticePrefsChanged() { updateBadge(Backend.shared.sessions.map(\.shown)) }

    private func testLog(_ kind: String, _ n: NoticeRule.Notice) {
        guard Instance.isTest else { return }
        let actions = SystemNotice.actions(n).map(\.title).joined(separator: "|")
        let line = [String(Date().timeIntervalSince1970), kind, n.id, n.title, n.subtitle,
                    n.body.replacingOccurrences(of: "\n", with: " "), actions,
                    n.key.replacingOccurrences(of: "\n", with: "\\n")].joined(separator: "\t") + "\n"
        let path = Instance.home + "/notifications.log"
        if let h = FileHandle(forWritingAtPath: path) { h.seekToEndOfFile(); h.write(Data(line.utf8)); h.closeFile() }
        else { FileManager.default.createFile(atPath: path, contents: Data(line.utf8)) }
    }

    func notifyJoin(_ j: JoinRequest) {
        let title = String(j.title.prefix(80))
        let body = String((j.notice ?? j.system).prefix(200))
        if Instance.isTest {
            let line = "\(Date().timeIntervalSince1970)\t\(j.id)\t\(title)\t\(body)\n"
            let path = Instance.home + "/notifications.log"
            if let h = FileHandle(forWritingAtPath: path) { h.seekToEndOfFile(); h.write(Data(line.utf8)); h.closeFile() }
            else { FileManager.default.createFile(atPath: path, contents: Data(line.utf8)) }
            return
        }
        guard notificationsAvailable else { return }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        content.userInfo = ["join": j.id]
        let key = String(j.id.filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }.prefix(64))
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "join-" + key, content: content, trigger: nil))
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        done([.banner, .list, .sound])
    }

    private func post(_ n: NoticeRule.Notice, agent: String) {
        testLog("system", n)
        if n.needs { deliveredNeeds.insert(n.id) } else { deliveredNeeds.remove(n.id) }
        guard notificationsAvailable else { return }
        let c = UNUserNotificationCenter.current()
        let cat = SystemNotice.category(n, agent: agent)
        if categories[cat.identifier] == nil {
            categories[cat.identifier] = cat
            categoryOrder.append(cat.identifier)
            while categoryOrder.count > 64 { categories[categoryOrder.removeFirst()] = nil }
            c.setNotificationCategories(Set(categories.values))
        }
        let id = SystemNotice.identifier(n.id)
        c.removeDeliveredNotifications(withIdentifiers: [id])
        c.add(UNNotificationRequest(identifier: id, content: SystemNotice.content(n, sound: NoticePrefs.sound), trigger: nil))
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
        let info = response.notification.request.content.userInfo
        let action = response.actionIdentifier
        let reply = (response as? UNTextInputNotificationResponse)?.userText
        DispatchQueue.main.async {
            defer { done() }
            if info["join"] != nil {
                Instance.activate()
                self.window.showWindow(nil)
                return
            }
            guard let id = info["id"] as? String else { return }
            self.answerNotice(id: id, key: info["key"] as? String ?? "", action: action, reply: reply)
        }
    }

    @discardableResult
    func answerNotice(id: String, key: String, action: String, reply: String?) -> String {
        let current = Backend.shared.sessions.first { $0.id == id }?.shown
        switch SystemNotice.decide(action: action, key: key, current: current, reply: reply) {
        case .choose(let n):
            Backend.shared.post("choose", ["id": id, "n": n])
            return "choose"
        case .send(let text):
            Backend.shared.post("send", ["id": id, "text": text])
            return "send"
        case .open:
            Instance.activate()
            window.showWindow(nil)
            window.show(.session(id))
            return "open"
        }
    }

    private func buildMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem(); main.addItem(appItem)
        let app = NSMenu()
        app.addItem(withTitle: "About Thoth", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        let settingsItem = ClosureMenuItemKey(title: "Settings…", key: ",") { [weak self] in self?.showSettings() }
        settingsItem.setAccessibilityIdentifier("menu.settings")
        app.addItem(settingsItem)
        app.addItem(.separator())
        app.addItem(withTitle: "Hide Thoth", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "Quit Thoth", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = app

        let fileItem = NSMenuItem(); main.addItem(fileItem)
        let file = NSMenu(title: "File")
        file.addItem(ClosureMenuItemKey(title: "New Request", key: "n") { [weak self] in self?.window.show(.home) })
        file.addItem(ClosureMenuItemKey(title: "New Session…", key: "N") { [weak self] in self?.window.showNewSession() })
        file.addItem(.separator())
        file.addItem(withTitle: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        fileItem.submenu = file

        let editItem = NSMenuItem(); main.addItem(editItem)
        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        edit.addItem(.separator())
        edit.addItem(withTitle: "Find…", action: #selector(SessionDetailViewController.findInConversation(_:)), keyEquivalent: "f")
        editItem.submenu = edit

        let viewItem = NSMenuItem(); main.addItem(viewItem)
        let view = NSMenu(title: "View")
        view.addItem(ClosureMenuItemKey(title: "Home", key: "0") { [weak self] in self?.window.show(.home) })
        view.addItem(ClosureMenuItemKey(title: "All Sessions", key: "l") { [weak self] in self?.window.show(.sessions) })
        view.addItem(ClosureMenuItemKey(title: "All Devices", key: "e") { [weak self] in self?.window.show(.everywhere) })
        for i in 1...9 {
            view.addItem(ClosureMenuItemKey(title: "Session \(i)", key: "\(i)") { [weak self] in
                let list = Backend.shared.sessions
                if i <= list.count { self?.window.show(.session(list[i - 1].id)) }
            })
        }
        view.addItem(.separator())
        view.addItem(withTitle: "Toggle Sidebar", action: #selector(NSSplitViewController.toggleSidebar(_:)), keyEquivalent: "s")
        view.items.last?.keyEquivalentModifierMask = [.command, .control]
        viewItem.submenu = view

        let winItem = NSMenuItem(); main.addItem(winItem)
        let win = NSMenu(title: "Window")
        win.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        win.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        winItem.submenu = win
        NSApp.windowsMenu = win

        NSApp.mainMenu = main
    }
}

final class ClosureMenuItemKey: NSMenuItem {
    private let handler: () -> Void
    init(title: String, key: String, handler: @escaping () -> Void) {
        self.handler = handler
        super.init(title: title, action: #selector(fire), keyEquivalent: key)
        target = self
    }
    required init(coder: NSCoder) { fatalError() }
    @objc private func fire() { handler() }
}

ServerLauncher.runIfAsked(CommandLine.arguments)

let migratedDefaults = LegacyDefaults.migrate()
if CommandLine.arguments.contains("--migrate-defaults-only") {
    UserDefaults.standard.synchronize()
    print("migrated \(migratedDefaults) keys")
    exit(0)
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
if Theme.web { app.appearance = NSAppearance(named: .aqua) }
app.setActivationPolicy(.regular)
app.run()
