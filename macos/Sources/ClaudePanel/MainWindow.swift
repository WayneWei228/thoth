import AppKit

enum Page: Equatable {
    case home
    case sessions
    case everywhere
    case session(String)
    case settings
    case setup
}

final class MainWindowController: NSWindowController, NSWindowDelegate {
    let split = NSSplitViewController()
    let sidebar = SidebarViewController()
    let content = ContentContainer()
    let home = HomeViewController()
    let sessionsPage = SessionsViewController()
    let everywhere = EverywhereViewController()
    let detail = SessionDetailViewController()
    let settings = SettingsViewController()
    let setupPage = SetupPageController()
    private(set) var page: Page = .home

    init() {
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
                         styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                         backing: .buffered, defer: false)
        w.title = "Thoth"
        w.titlebarAppearsTransparent = true
        w.titleVisibility = .hidden
        if Theme.web { w.backgroundColor = Theme.paper }
        w.minSize = NSSize(width: 900, height: 560)
        super.init(window: w)
        w.delegate = self

        let sideItem = NSSplitViewItem(sidebarWithViewController: sidebar)
        sideItem.minimumThickness = SidebarWidth.minimum
        sideItem.maximumThickness = SidebarWidth.maximum(windowWidth: w.frame.width)
        sideItem.canCollapse = true
        let contentItem = NSSplitViewItem(viewController: content)
        split.addSplitViewItem(sideItem)
        split.addSplitViewItem(contentItem)
        split.splitView.autosaveName = "ClaudePanelSplit"
        w.contentViewController = split
        addSidebarButton(w)
        w.setFrameAutosaveName("ClaudePanelMain")
        if !w.setFrameUsingName("ClaudePanelMain") || w.frame.width <= 901 {
            let vis = (NSScreen.main ?? NSScreen.screens[0]).visibleFrame
            let size = NSSize(width: min(1320, vis.width - 80), height: min(860, vis.height - 60))
            w.setFrame(NSRect(x: vis.midX - size.width / 2, y: vis.midY - size.height / 2, width: size.width, height: size.height), display: true)
        }
        fitSidebarLimit()

        sidebar.onSelect = { [weak self] page in self?.show(page, focus: false) }
        sidebar.onClickSession = { [weak self] id in
            guard let self, self.page == .session(id) else { return }
            self.detail.focusInput()
        }
        Backend.shared.onChange.append { [weak self] in self?.refresh() }
        let last = LastPage.load()
        if case .session = last { restorePending = true }
        show(last)
    }
    private var restorePending = false
    private var restoreUntil: Date?
    private var retryQueued = false
    required init?(coder: NSCoder) { fatalError() }

    func windowDidResize(_ notification: Notification) { fitSidebarLimit() }

    private func fitSidebarLimit() {
        guard let w = window, let item = split.splitViewItems.first else { return }
        item.maximumThickness = SidebarWidth.maximum(windowWidth: w.frame.width)
    }

    private func addSidebarButton(_ w: NSWindow) {
        let b = NSButton(image: Theme.icon("sidebar.left", "Show or Hide Sidebar")!, target: split,
                         action: #selector(NSSplitViewController.toggleSidebar(_:)))
        b.bezelStyle = .accessoryBarAction
        b.isBordered = false
        b.contentTintColor = .secondaryLabelColor
        b.toolTip = "Show or Hide Sidebar (⌃⌘S)"
        b.setAccessibilityIdentifier("window.sidebarToggle")
        b.frame = NSRect(x: 6, y: 0, width: 28, height: 28)
        let box = NSView(frame: NSRect(x: 0, y: 0, width: 36, height: 28))
        box.addSubview(b)
        let acc = NSTitlebarAccessoryViewController()
        acc.view = box
        acc.layoutAttribute = .leading
        w.addTitlebarAccessoryViewController(acc)
    }

    func show(_ p: Page, focus: Bool = true) {
        let was = page
        page = p
        if p != .home { RouteWatcher.shared.leftHome() }
        if case .session = p { AppDelegate.shared?.noticesMayBeStale() }
        LastPage.save(p)
        switch p {
        case .home: content.set(home)
        case .sessions: content.set(sessionsPage)
        case .everywhere:
            content.set(everywhere)
            if was == .everywhere { everywhere.reload() }
        case .settings: content.set(settings); settings.reload()
        case .setup: content.set(setupPage); setupPage.load()
        case .session(let id):
            content.set(detail)
            detail.load(id, focus: focus)
        }
        sidebar.select(p)
        refresh()
    }

    func refresh() {
        let note = Backend.shared.connected ? nil : Backend.shared.serverNote
        window?.subtitle = note ?? ""
        content.setBanner(note)
        sidebar.reload()
        switch page {
        case .home: home.reload()
        case .sessions: sessionsPage.reload()
        case .everywhere: break
        case .settings: settings.refreshUpdates()
        case .setup: break
        case .session(let id):
            let b = Backend.shared
            if restorePending && b.connected { restorePending = false; restoreUntil = Date().addingTimeInterval(8) }
            let waiting = restorePending || b.restoring || (restoreUntil.map { Date() < $0 } ?? false)
            let here = b.session(id)
            if here == nil, let s = b.sessions.first(where: { $0.preparedAs == id }) { show(.session(s.id)); return }
            let want = LastPage.savedSid(id)
            let launching = restorePending || restoreUntil != nil
            if b.connected, let want, here == nil || (launching && here!.sid != want) {
                if let s = b.sessions.first(where: { $0.sid == want }) { restoreUntil = nil; show(.session(s.id)); return }
                if waiting { retryRefresh(); return }
                restoreUntil = nil
                if here == nil || !here!.sid.isEmpty { show(.sessions); return }
            }
            if here == nil && b.connected {
                if waiting { retryRefresh() } else { restoreUntil = nil; show(.sessions) }
            } else {
                if let here, !launching || want == nil || here.sid == want || !waiting { restoreUntil = nil; LastPage.save(page) }
                detail.reload()
            }
        }
        let needs = Backend.shared.sessions.filter { $0.sessionState == .needs }.count
        NSApp.dockTile.badgeLabel = needs > 0 ? "\(needs)" : nil
    }

    private func retryRefresh() {
        guard !retryQueued else { return }
        retryQueued = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in self?.retryQueued = false; self?.refresh() }
    }

    func sessionClosed(_ id: String) {
        if page == .session(id) { show(.sessions) }
    }

    func showNewSession(folder: String = "", routeId: String? = nil) {
        guard let w = window else { return }
        let sheet = NewSessionController(folder: folder, routeId: routeId)
        w.contentViewController?.presentAsSheet(sheet)
    }
}

extension NSLayoutConstraint.Priority {
    static let pageFill = NSLayoutConstraint.Priority(NSLayoutConstraint.Priority.windowSizeStayPut.rawValue - 1)
    static let belowSidebarHold = NSLayoutConstraint.Priority(255)
    static let belowPageFill = NSLayoutConstraint.Priority(NSLayoutConstraint.Priority.pageFill.rawValue - 1)
}

extension NSLayoutConstraint {
    func with(priority p: NSLayoutConstraint.Priority) -> NSLayoutConstraint { priority = p; return self }
}

final class ContentContainer: NSViewController {
    private var currentVC: NSViewController?
    private let banner = NSTextField(wrappingLabelWithString: "")
    override func loadView() {
        view = NSView()
        view.clipsToBounds = true
        if Theme.web { view.wantsLayer = true; view.layer?.backgroundColor = Theme.paper.cgColor }
        banner.isHidden = true
        banner.wantsLayer = true
        banner.drawsBackground = true
        banner.backgroundColor = NSColor.systemOrange.withAlphaComponent(0.18)
        banner.textColor = .labelColor
        banner.font = Theme.font(.body, .medium)
        banner.alignment = .center
        banner.layer?.cornerRadius = 8
        banner.setAccessibilityIdentifier("main.serverNote")
        banner.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(banner)
        NSLayoutConstraint.activate([
            banner.topAnchor.constraint(equalTo: view.topAnchor, constant: 40),
            banner.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            banner.widthAnchor.constraint(lessThanOrEqualTo: view.widthAnchor, constant: -48),
            banner.widthAnchor.constraint(lessThanOrEqualToConstant: 720),
        ])
    }

    func setBanner(_ text: String?) {
        _ = view
        banner.stringValue = text.map { "  \($0)  " } ?? ""
        banner.isHidden = text == nil
    }

    func set(_ vc: NSViewController) {
        guard vc !== currentVC else { return }
        currentVC?.view.removeFromSuperview()
        currentVC?.removeFromParent()
        addChild(vc)
        vc.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(vc.view)
        NSLayoutConstraint.activate([
            vc.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            vc.view.trailingAnchor.constraint(equalTo: view.trailingAnchor).with(priority: .pageFill),
            vc.view.topAnchor.constraint(equalTo: view.topAnchor),
            vc.view.bottomAnchor.constraint(equalTo: view.bottomAnchor).with(priority: .pageFill),
        ])
        view.addSubview(banner, positioned: .above, relativeTo: vc.view)
        currentVC = vc
    }
}

final class SidebarTable: NSTableView {
    var drivenRow: Int?
    override var clickedRow: Int { drivenRow ?? super.clickedRow }
}

private enum SideRow {
    case nav(Page, String, String)
    case header(String)
    case session(Session)
    case device(String, Bool, PeerInfo?)
    case join(JoinRequest)
    case confirm(PendingConfirm)
}

final class SidebarViewController: NSViewController, NSTableViewDataSource, NSTableViewDelegate {
    var onSelect: ((Page) -> Void)?
    var onClickSession: ((String) -> Void)?
    private let table = SidebarTable()
    private var rows: [SideRow] = []
    private var sections: [String?] = []
    private var manualOrder = SidebarOrder.load()
    private var pinned = SidebarPins.load()
    private static let dragType = NSPasteboard.PasteboardType("build.thoth.sidebar.session")
    private var orderKey: [String: Double] = [:]
    private var lastState: [String: SessionState] = [:]
    private var selectedPage: Page = .home
    private var suppress = false
    private var sel = ScopedSelection()
    private var selecting: Bool { sel.active }
    private var scope: String { sel.scope }
    private var checked: Set<String> { sel.checked }
    private var hints: [String: String] { sel.hints }
    private let tidyFollow = TidyFollow()
    private var deciding: Set<String> = []
    private var renaming: InlineRenameField?
    private var pendingNames: [String: String] = [:]
    private var reloadWaiting = false
    private static let joinHeader = "Wants to join"
    private static let confirmHeader = "Needs your confirmation"
    private let bar = NSView()
    private var barHeight: NSLayoutConstraint!
    private let barLabel = label("", .caption, color: .secondaryLabelColor)
    private lazy var closeBtn: NSButton = {
        let b = NSButton(title: "Close", target: self, action: #selector(closeChecked))
        b.bezelStyle = .rounded; b.controlSize = .small
        b.setAccessibilityIdentifier("sidebar.closeSelected")
        return b
    }()
    private lazy var doneBtn: NSButton = {
        let b = NSButton(title: "Done", target: self, action: #selector(toggleSelecting))
        b.bezelStyle = .rounded; b.controlSize = .small
        b.setAccessibilityIdentifier("sidebar.selectDone")
        return b
    }()
    private lazy var allBtn: NSButton = {
        let b = NSButton(title: "All", target: self, action: #selector(checkAll))
        b.bezelStyle = .rounded; b.controlSize = .small
        b.setAccessibilityIdentifier("sidebar.selectAll")
        return b
    }()

    override func loadView() {
        let scroll = NSScrollView()
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        table.style = .sourceList
        table.headerView = nil
        table.backgroundColor = .clear
        table.rowSizeStyle = .custom
        table.intercellSpacing = NSSize(width: 0, height: 2)
        table.addTableColumn(NSTableColumn(identifier: .init("c")))
        table.dataSource = self
        table.delegate = self
        table.target = self
        table.action = #selector(rowClicked)
        table.doubleAction = #selector(rowDoubleClicked)
        table.registerForDraggedTypes([Self.dragType])
        table.setDraggingSourceOperationMask(.move, forLocal: true)
        table.draggingDestinationFeedbackStyle = .gap
        table.menu = NSMenu()
        table.menu?.delegate = self
        scroll.documentView = table

        let root = NSView()
        let web = Theme.web
        if web {
            root.wantsLayer = true
            root.layer?.backgroundColor = Theme.side.cgColor
        }
        let brand = label("Thoth", .body, weight: .semibold, color: web ? Theme.ink : .secondaryLabelColor)
        if web { brand.font = Theme.serif(21) }
        let mark = NSImageView(image: web ? Theme.mark(height: 20) : NSImage())
        mark.isHidden = !web
        mark.translatesAutoresizingMaskIntoConstraints = false
        root.addSubview(mark)
        let newBtn = NSButton(image: Theme.icon("plus", "New Session")!, target: self, action: #selector(newSession))
        newBtn.bezelStyle = .accessoryBarAction
        newBtn.isBordered = false
        newBtn.toolTip = "New session in a folder"
        newBtn.setAccessibilityIdentifier("sidebar.newSession")
        newBtn.translatesAutoresizingMaskIntoConstraints = false
        scroll.translatesAutoresizingMaskIntoConstraints = false
        let settingsBtn = NSButton(title: "Settings", image: Theme.icon("gearshape", "Settings")!, target: self, action: #selector(openSettings))
        settingsBtn.bezelStyle = .accessoryBarAction
        settingsBtn.isBordered = false
        settingsBtn.imagePosition = .imageLeading
        settingsBtn.imageHugsTitle = true
        settingsBtn.font = Theme.font(.body)
        settingsBtn.contentTintColor = web ? Theme.ink : .secondaryLabelColor
        settingsBtn.setAccessibilityIdentifier("sidebar.settings")
        settingsBtn.translatesAutoresizingMaskIntoConstraints = false
        root.addSubview(brand); root.addSubview(newBtn); root.addSubview(scroll); root.addSubview(settingsBtn)
        bar.translatesAutoresizingMaskIntoConstraints = false
        bar.wantsLayer = true
        bar.setAccessibilityIdentifier("sidebar.selectBar")
        let line = NSBox(); line.boxType = .separator; line.translatesAutoresizingMaskIntoConstraints = false
        for v in [line, barLabel, allBtn, closeBtn, doneBtn] as [NSView] { v.translatesAutoresizingMaskIntoConstraints = false; bar.addSubview(v) }
        root.addSubview(bar)
        barHeight = bar.heightAnchor.constraint(equalToConstant: 0)
        bar.isHidden = true
        NSLayoutConstraint.activate([
            bar.leadingAnchor.constraint(equalTo: root.leadingAnchor), bar.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            bar.bottomAnchor.constraint(equalTo: root.bottomAnchor), barHeight,
            line.topAnchor.constraint(equalTo: bar.topAnchor), line.leadingAnchor.constraint(equalTo: bar.leadingAnchor), line.trailingAnchor.constraint(equalTo: bar.trailingAnchor),
            barLabel.leadingAnchor.constraint(equalTo: bar.leadingAnchor, constant: 12), barLabel.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
            doneBtn.trailingAnchor.constraint(equalTo: bar.trailingAnchor, constant: -10), doneBtn.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
            closeBtn.trailingAnchor.constraint(equalTo: doneBtn.leadingAnchor, constant: -6), closeBtn.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
            allBtn.trailingAnchor.constraint(equalTo: closeBtn.leadingAnchor, constant: -6), allBtn.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
            barLabel.trailingAnchor.constraint(lessThanOrEqualTo: allBtn.leadingAnchor, constant: -6),
        ])
        NSLayoutConstraint.activate([
            brand.topAnchor.constraint(equalTo: root.topAnchor, constant: 14),
            mark.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 116),
            mark.centerYAnchor.constraint(equalTo: brand.centerYAnchor, constant: 1),
            web ? brand.leadingAnchor.constraint(equalTo: mark.trailingAnchor, constant: 7)
                : brand.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 118),
            newBtn.centerYAnchor.constraint(equalTo: brand.centerYAnchor),
            brand.trailingAnchor.constraint(lessThanOrEqualTo: newBtn.leadingAnchor, constant: -6),
            newBtn.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -12),
            scroll.topAnchor.constraint(equalTo: root.topAnchor, constant: 44),
            scroll.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            scroll.bottomAnchor.constraint(equalTo: settingsBtn.topAnchor, constant: -6),
            settingsBtn.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 18),
            settingsBtn.bottomAnchor.constraint(equalTo: bar.topAnchor, constant: -12),
        ])
        view = root
        reload()
    }

    @objc private func newSession() { AppDelegate.shared.window.showNewSession() }
    @objc private func openSettings() { AppDelegate.shared.showSettings() }

    @objc func toggleSelecting() { sel.stop(); reload() }

    @objc private func groupSelect(_ sender: NSButton) {
        sel.pressSelect(sender.identifier?.rawValue ?? "")
        reload()
    }

    private func tickable(_ s: Session) -> Bool { sel.tickable(device: s.device) }

    private static func item(_ s: Session) -> ScopedSelection.Item {
        .init(id: s.id, device: s.device, busy: s.sessionState == .working || s.sessionState == .needs, offline: s.isOffline)
    }

    @objc private func tidy(_ sender: NSButton) {
        let s = sender.identifier?.rawValue ?? ""
        guard !tidyFollow.busy(s) else { return }
        tidyFollow.starting.insert(s)
        reload()
        Backend.shared.send("tidyStart", s.isEmpty ? [:] : ["device": s], fail: { [weak self] msg in
            self?.tidyFollow.startFailed(s); self?.reload(); Toast.error(msg)
        }) { [weak self] json in
            guard let self else { return }
            if let id = json["id"] as? String { self.tidyFollow.started(s, id: id) } else { self.tidyFollow.startFailed(s) }
            self.reload()
            DispatchQueue.main.asyncAfter(deadline: .now() + TidyFollow.pendingSeconds + 1) { [weak self] in self?.reload() }
        }
    }

    private func followTidy() {
        let r = tidyFollow.update(Backend.shared.tidy)
        for e in r.errors { Toast.error(e) }
        for j in r.apply where !selecting || scope == j.scope { sel.apply(j) }
    }

    @objc private func checkBox(_ sender: NSButton) {
        guard let id = sender.identifier?.rawValue else { return }
        toggle(id)
    }

    private func toggle(_ id: String) { sel.toggle(id); reload() }

    @objc private func checkAll() {
        sel.toggleAll(Set(Backend.shared.sessions.filter(tickable).map(\.id)))
        reload()
    }

    @objc func closeChecked() {
        let all = Backend.shared.sessions
        let ids = Set(sel.toClose(all.map(Self.item)))
        let list = all.filter { ids.contains($0.id) }
        if Closing.request(list, many: true) { sel.stop(); reload() }
    }

    private func updateBar() {
        bar.isHidden = !selecting
        barHeight.constant = selecting ? 40 : 0
        let n = checked.count
        barLabel.stringValue = n == 0 ? (hints.isEmpty ? "Tick sessions to close" : "AI: nothing to close") : "\(n) selected"
        closeBtn.title = n == 0 ? "Close" : "Close \(n)"
        closeBtn.isEnabled = n > 0
        allBtn.title = checked.count == Backend.shared.sessions.filter(tickable).count && n > 0 ? "None" : "All"
    }

    func reload() {
        if renaming != nil { reloadWaiting = true; return }
        let sessions = Backend.shared.sessions
        for s in sessions where pendingNames[s.id] == s.name { pendingNames[s.id] = nil }
        followTidy()
        sel.reconcile(sessions.map(Self.item))
        let local = sessions.filter { !$0.isRemote }
        let needs = local.filter { $0.sessionState == .needs }
        var r: [SideRow] = [
            .nav(.home, "New Request", "square.and.pencil"),
            .nav(.sessions, "All Sessions", "square.grid.2x2"),
            .nav(.everywhere, "All Devices", "desktopcomputer"),
        ]
        let joins = Backend.shared.joins
        deciding.formIntersection(joins.map(\.id))
        if !joins.isEmpty {
            r.append(.header(Self.joinHeader))
            r += joins.map { .join($0) }
        }
        let confirms = Backend.shared.confirms.filter { !LocalAuth.shared.isHandling($0.id) }
        if !confirms.isEmpty {
            r.append(.header(Self.confirmHeader))
            r += confirms.map { .confirm($0) }
        }
        if !needs.isEmpty {
            r.append(.header("Needs you"))
            r += needs.map { .session($0) }
        }
        for s in sessions {
            let state = s.sessionState
            if orderKey[s.id] == nil { orderKey[s.id] = s.activity }
            else if lastState[s.id] == .working && state != .working { orderKey[s.id] = Date().timeIntervalSince1970 * 1000 }
            lastState[s.id] = state
        }
        if !sessions.isEmpty {
            let kept = SidebarOrder.prune(manualOrder, keep: Set(sessions.map(\.id)))
            if kept != manualOrder { manualOrder = kept; SidebarOrder.store(kept) }
            let pins = SidebarOrder.prune(pinned, keep: Set(sessions.map(\.id)))
            if pins != pinned { pinned = pins; SidebarPins.store(pins) }
        }
        var sec: [String?] = Array(repeating: nil, count: r.count)
        let rest = ordered(local.filter { $0.sessionState != .needs }
            .sorted { (orderKey[$0.id] ?? 0, $0.id) > (orderKey[$1.id] ?? 0, $1.id) })
        if !rest.isEmpty {
            r.append(.header("Recent"))
            r += rest.map { .session($0) }
            sec.append(nil)
            sec += rest.map { _ in "recent" }
        }
        let peers = Backend.shared.peers
        var devices: [String] = peers.map(\.device)
        for s in sessions { if let d = s.device, !devices.contains(d) { devices.append(d) } }
        for d in devices.sorted() {
            let items = sessions.filter { $0.device == d }
            let peer = peers.first { $0.device == d }
            r.append(.device(d, peer.map { !$0.online } ?? items.allSatisfy(\.isOffline), peer))
            let sorted = ordered(items.sorted { ($0.sessionState.rank, -(orderKey[$0.id] ?? 0), $0.id) < ($1.sessionState.rank, -(orderKey[$1.id] ?? 0), $1.id) })
            r += sorted.map { .session($0) }
            sec.append(nil)
            sec += sorted.map { _ in "device:" + d }
        }
        rows = r
        sections = sec + Array(repeating: nil, count: max(0, r.count - sec.count))
        if isViewLoaded { updateBar() }
        suppress = true
        table.reloadData()
        select(selectedPage)
        suppress = false
    }

    private func ordered(_ list: [Session]) -> [Session] {
        let byId = Dictionary(list.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        return SidebarPins.first(SidebarOrder.apply(manual: manualOrder, to: list.map(\.id)), pinned: pinned).compactMap { byId[$0] }
    }

    func tableView(_ tableView: NSTableView, pasteboardWriterForRow row: Int) -> NSPasteboardWriting? {
        guard !selecting, renaming == nil, sections.indices.contains(row), sections[row] != nil,
              case .session(let s) = rows[row] else { return nil }
        let item = NSPasteboardItem()
        item.setString(s.id, forType: Self.dragType)
        return item
    }

    private func dragSource(_ info: NSDraggingInfo) -> Int? {
        guard let id = info.draggingPasteboard.string(forType: Self.dragType) else { return nil }
        return rows.firstIndex { if case .session(let s) = $0 { return s.id == id } else { return false } }
    }

    func tableView(_ tableView: NSTableView, validateDrop info: NSDraggingInfo, proposedRow row: Int,
                   proposedDropOperation op: NSTableView.DropOperation) -> NSDragOperation {
        guard op == .above, let src = dragSource(info), SidebarOrder.gap(from: src, to: row, sections: sections) != nil else { return [] }
        return .move
    }

    func tableView(_ tableView: NSTableView, acceptDrop info: NSDraggingInfo, row: Int, dropOperation: NSTableView.DropOperation) -> Bool {
        guard let src = dragSource(info), let gap = SidebarOrder.gap(from: src, to: row, sections: sections),
              case .session(let moved) = rows[src], let sec = sections[src] else { return false }
        let ids = rows.indices.compactMap { i -> String? in
            if sections[i] == sec, case .session(let s) = rows[i] { return s.id } else { return nil }
        }
        manualOrder = SidebarOrder.save(section: SidebarOrder.move(moved.id, toGap: gap, in: ids), into: manualOrder)
        SidebarOrder.store(manualOrder)
        reload()
        return true
    }

    func select(_ p: Page) {
        selectedPage = p
        let idx = rows.firstIndex { row in
            switch (row, p) {
            case (.nav(let a, _, _), _): return a == p
            case (.session(let s), .session(let id)): return s.id == id
            default: return false
            }
        }
        suppress = true
        if selecting { table.deselectAll(nil) }
        else if let idx { table.selectRowIndexes([idx], byExtendingSelection: false) } else { table.deselectAll(nil) }
        suppress = false
    }

    func numberOfRows(in tableView: NSTableView) -> Int { rows.count }

    func tableView(_ tableView: NSTableView, isGroupRow row: Int) -> Bool {
        switch rows[row] {
        case .header, .device: return true
        default: return false
        }
    }

    func tableView(_ tableView: NSTableView, heightOfRow row: Int) -> CGFloat {
        switch rows[row] {
        case .header: return 26
        case .device(_, _, let peer): return peer?.showsUpdateButton == true ? 32 : 26
        case .nav: return 30
        case .join(let j): return (j.digits ?? "").isEmpty ? 64 : 118
        case .confirm: return 84
        case .session(let s): return (s.title?.isEmpty == false || (selecting && hints[s.id] != nil)) ? 44 : 30
        }
    }

    func tableView(_ tableView: NSTableView, shouldSelectRow row: Int) -> Bool {
        if case .header = rows[row] { return false }
        if case .device = rows[row] { return false }
        if case .join = rows[row] { return false }
        if case .confirm = rows[row] { return false }
        if selecting { return false }
        return true
    }

    func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView? {
        let v = cellView(row)
        switch rows[row] {
        case .nav(let p, _, _): v?.setAccessibilityIdentifier(navID(p))
        case .session(let s):
            v?.setAccessibilityIdentifier("session.\(s.name)")
            v?.setAccessibilityLabel("\(s.name), \(s.sessionState.label)")
        case .header(let t): v?.setAccessibilityIdentifier("header.\(t)")
        case .device(let device, let off, let peer):
            v?.setAccessibilityIdentifier("sidebar.device.\(device)")
            let note = peer?.note ?? (off ? "offline" : nil)
            v?.setAccessibilityLabel(note.map { "\(device), \($0)" } ?? device)
        case .join(let j):
            v?.setAccessibilityIdentifier("join.\(j.name)")
        case .confirm(let p):
            v?.setAccessibilityIdentifier("confirm.\(p.action)")
        }
        return v
    }

    private func groupButtons(scope s: String, offline: Bool, count: Int) -> (NSButton, NSButton) {
        let busy = tidyFollow.busy(s)
        let older = !s.isEmpty && Backend.shared.peers.first { $0.device == s }?.tidy == false
        let g = GroupButtons(scope: s, offline: offline, count: count, busy: busy, selecting: selecting, current: scope, older: older)
        let device = s
        let tb = NSButton(title: g.tidy, target: self, action: #selector(tidy(_:)))
        tb.isEnabled = !busy && g.tidyDisabled.isEmpty
        tb.toolTip = g.tidyDisabled.isEmpty ? "AI suggests which sessions to close (one-off tasks that are done)" : g.tidyDisabled
        if s.isEmpty { tb.setAccessibilityIdentifier("sidebar.tidy") } else { tb.setAccessibilityIdentifier("sidebar.device.\(device).tidy") }
        let b = NSButton(title: g.select, target: self, action: #selector(groupSelect(_:)))
        b.isEnabled = g.disabled.isEmpty
        if !g.disabled.isEmpty { b.toolTip = g.disabled }
        if s.isEmpty { b.setAccessibilityIdentifier("sidebar.select") } else { b.setAccessibilityIdentifier("sidebar.device.\(device).select") }
        for x in [tb, b] {
            x.identifier = NSUserInterfaceItemIdentifier(s)
            x.isBordered = false
            x.font = Theme.font(.caption, .medium)
            x.contentTintColor = x.isEnabled ? Theme.accent : .tertiaryLabelColor
            x.translatesAutoresizingMaskIntoConstraints = false
            x.setContentCompressionResistancePriority(.required, for: .horizontal)
        }
        return (tb, b)
    }

    private var firstSessionHeader: String? {
        for r in rows { if case .header(let t) = r, t != Self.joinHeader, t != Self.confirmHeader { return t } }
        return nil
    }

    private func cellView(_ row: Int) -> NSView? {
        switch rows[row] {
        case .header(let t):
            let l = Theme.sectionHeader(t)
            let v = NSView(); v.addSubview(l)
            NSLayoutConstraint.activate([l.leadingAnchor.constraint(equalTo: v.leadingAnchor, constant: 8), l.bottomAnchor.constraint(equalTo: v.bottomAnchor, constant: -4)])
            if t == firstSessionHeader {
                let (tb, b) = groupButtons(scope: "", offline: false, count: Backend.shared.sessions.filter { !$0.isRemote }.count)
                v.addSubview(tb); v.addSubview(b)
                NSLayoutConstraint.activate([b.trailingAnchor.constraint(equalTo: v.trailingAnchor, constant: -8), b.firstBaselineAnchor.constraint(equalTo: l.firstBaselineAnchor),
                                             tb.trailingAnchor.constraint(equalTo: b.leadingAnchor, constant: -10), tb.firstBaselineAnchor.constraint(equalTo: l.firstBaselineAnchor)])
            }
            return v
        case .device(let d, let off, let peer):
            let img = NSImageView(image: Theme.icon("desktopcomputer", d)!)
            img.contentTintColor = off ? .tertiaryLabelColor : .secondaryLabelColor
            img.translatesAutoresizingMaskIntoConstraints = false
            let note = peer?.note ?? (off ? "offline" : nil)
            let color: NSColor = peer?.update == "failed" ? Theme.red : peer?.update == "needed" ? .systemOrange : .tertiaryLabelColor
            let l = label(note.map { "\(d) · \($0)" } ?? d, .caption, weight: .semibold, color: color)
            l.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
            if let peer, peer.canUpdate {
                let why = peer.error.flatMap { $0.isEmpty ? nil : $0 + "\n" } ?? ""
                l.toolTip = why + (peer.online ? "This computer runs an older Thoth than this Mac." : "Offline: Update sends it when it is back.")
            }
            let device = d
            let dot = StatusDot(); dot.state = off ? .stopped : .idle
            dot.toolTip = off ? "Offline" : "Online"
            dot.setAccessibilityElement(true)
            dot.setAccessibilityRole(.image)
            dot.setAccessibilityLabel(off ? "Offline" : "Online")
            dot.setAccessibilityIdentifier("sidebar.device.\(device).status")
            let v = NSView(); v.addSubview(img); v.addSubview(l); v.addSubview(dot)
            NSLayoutConstraint.activate([
                img.leadingAnchor.constraint(equalTo: v.leadingAnchor, constant: 8), img.centerYAnchor.constraint(equalTo: v.centerYAnchor),
                img.widthAnchor.constraint(equalToConstant: 13), img.heightAnchor.constraint(equalToConstant: 13),
                l.leadingAnchor.constraint(equalTo: img.trailingAnchor, constant: 5), l.centerYAnchor.constraint(equalTo: v.centerYAnchor),
                dot.leadingAnchor.constraint(equalTo: l.trailingAnchor, constant: 7), dot.centerYAnchor.constraint(equalTo: l.centerYAnchor),
            ])
            var right: NSView?
            if let peer, peer.showsUpdateButton {
                let b = NSButton(title: peer.update == "failed" ? "Retry" : "Update", target: self, action: #selector(updateDeviceButton(_:)))
                b.isBordered = false
                b.wantsLayer = true
                b.layer?.backgroundColor = (peer.update == "failed" ? Theme.red : NSColor.systemOrange).cgColor
                b.layer?.cornerRadius = 5
                b.attributedTitle = NSAttributedString(string: b.title, attributes: [.foregroundColor: NSColor.white, .font: Theme.font(.caption, .semibold)])
                b.image = Theme.icon("arrow.down.circle.fill", "Update")
                b.contentTintColor = .white
                b.imagePosition = .imageLeading
                b.imageHugsTitle = true
                b.widthAnchor.constraint(equalToConstant: b.intrinsicContentSize.width + 16).isActive = true
                b.heightAnchor.constraint(equalToConstant: 20).isActive = true
                b.identifier = NSUserInterfaceItemIdentifier(d)
                b.toolTip = "Send this Mac's Thoth to \(d): it installs it and restarts; its sessions keep running"
                b.setAccessibilityIdentifier("sidebar.device.\(device).updateButton")
                right = b
            } else if peer?.update == "updating" {
                let sp = NSProgressIndicator()
                sp.style = .spinning
                sp.controlSize = .small
                sp.startAnimation(nil)
                sp.setAccessibilityIdentifier("sidebar.device.\(device).updating")
                right = sp
            }
            let (tb, sb) = groupButtons(scope: d, offline: off, count: Backend.shared.sessions.filter { $0.device == d }.count)
            v.addSubview(tb); v.addSubview(sb)
            NSLayoutConstraint.activate([
                tb.trailingAnchor.constraint(equalTo: sb.leadingAnchor, constant: -10), tb.centerYAnchor.constraint(equalTo: l.centerYAnchor),
                sb.centerYAnchor.constraint(equalTo: l.centerYAnchor),
                dot.trailingAnchor.constraint(lessThanOrEqualTo: tb.leadingAnchor, constant: -6),
            ])
            if let right {
                right.translatesAutoresizingMaskIntoConstraints = false
                v.addSubview(right)
                NSLayoutConstraint.activate([
                    right.trailingAnchor.constraint(equalTo: v.trailingAnchor, constant: -8), right.centerYAnchor.constraint(equalTo: v.centerYAnchor),
                    sb.trailingAnchor.constraint(equalTo: right.leadingAnchor, constant: -8),
                ])
            } else {
                sb.trailingAnchor.constraint(equalTo: v.trailingAnchor, constant: -8).isActive = true
            }
            return v
        case .join(let j):
            return joinCell(j)
        case .confirm(let p):
            return confirmCell(p)
        case .nav(_, let title, let symbol):
            let v = NSTableCellView()
            let img = NSImageView(image: Theme.icon(symbol, title)!)
            img.contentTintColor = Theme.accent
            img.translatesAutoresizingMaskIntoConstraints = false
            let l = label(title, .body, weight: .medium)
            v.addSubview(img); v.addSubview(l)
            NSLayoutConstraint.activate([
                img.leadingAnchor.constraint(equalTo: v.leadingAnchor, constant: 6), img.centerYAnchor.constraint(equalTo: v.centerYAnchor),
                img.widthAnchor.constraint(equalToConstant: 18),
                l.leadingAnchor.constraint(equalTo: img.trailingAnchor, constant: 8), l.centerYAnchor.constraint(equalTo: v.centerYAnchor),
                l.trailingAnchor.constraint(lessThanOrEqualTo: v.trailingAnchor, constant: -6),
            ])
            return v
        case .session(let s):
            let v = NSTableCellView()
            let dot: NSView
            if selecting && tickable(s) {
                let cb = NSButton(checkboxWithTitle: "", target: self, action: #selector(checkBox(_:)))
                cb.state = checked.contains(s.id) ? .on : .off
                cb.identifier = NSUserInterfaceItemIdentifier(s.id)
                cb.setAccessibilityIdentifier("select.\(s.name)")
                cb.translatesAutoresizingMaskIntoConstraints = false
                dot = cb
            } else {
                let d = StatusDot(); d.state = s.sessionState; dot = d
            }
            let name: NSTextField = renaming?.sessionId == s.id ? renaming! : label(pendingNames[s.id] ?? s.name, .body, weight: .medium)
            let time = label(s.sessionState == .needs ? "Needs you" : ago(s.activity), .caption, color: s.sessionState == .needs ? Theme.red : .tertiaryLabelColor)
            time.setContentCompressionResistancePriority(.required, for: .horizontal)
            v.addSubview(dot); v.addSubview(name); v.addSubview(time)
            var lead: NSView = dot
            var cons: [NSLayoutConstraint] = []
            if pinned.contains(s.id) {
                let pin = NSImageView(image: NSImage(systemSymbolName: "pin.fill", accessibilityDescription: "Pinned")!)
                pin.symbolConfiguration = .init(pointSize: 9, weight: .regular)
                pin.contentTintColor = NSColor.secondaryLabelColor.withAlphaComponent(0.8)
                pin.toolTip = "Pinned: stays on top and is not closed by Close Other / Below / Above"
                pin.setAccessibilityIdentifier("sidebar.pinned.\(s.name)")
                pin.translatesAutoresizingMaskIntoConstraints = false
                v.addSubview(pin)
                cons += [pin.leadingAnchor.constraint(equalTo: dot.trailingAnchor, constant: selecting ? 6 : 8),
                         pin.centerYAnchor.constraint(equalTo: name.centerYAnchor)]
                lead = pin
            }
            cons += [
                dot.leadingAnchor.constraint(equalTo: v.leadingAnchor, constant: selecting ? 6 : 10),
                name.leadingAnchor.constraint(equalTo: lead.trailingAnchor, constant: lead === dot ? (selecting ? 6 : 10) : 4),
                time.trailingAnchor.constraint(equalTo: v.trailingAnchor, constant: -8),
                time.firstBaselineAnchor.constraint(equalTo: name.firstBaselineAnchor),
            ]
            if let badge = Pill.agent(s.agentId) {
                v.addSubview(badge)
                cons += [
                    badge.leadingAnchor.constraint(equalTo: name.trailingAnchor, constant: 6),
                    badge.centerYAnchor.constraint(equalTo: name.centerYAnchor),
                    badge.trailingAnchor.constraint(lessThanOrEqualTo: time.leadingAnchor, constant: -6),
                ]
            } else {
                cons.append(name.trailingAnchor.constraint(lessThanOrEqualTo: time.leadingAnchor, constant: -6))
            }
            let hint = selecting ? hints[s.id] : nil
            if let t = hint ?? s.title, !t.isEmpty {
                let sub = label(t, .caption, color: Theme.Text.secondary)
                v.addSubview(sub)
                cons += [
                    name.topAnchor.constraint(equalTo: v.topAnchor, constant: 5),
                    dot.centerYAnchor.constraint(equalTo: name.centerYAnchor),
                    sub.topAnchor.constraint(equalTo: name.bottomAnchor, constant: 1),
                    sub.leadingAnchor.constraint(equalTo: name.leadingAnchor),
                    sub.trailingAnchor.constraint(lessThanOrEqualTo: v.trailingAnchor, constant: -8),
                ]
            } else {
                cons += [name.centerYAnchor.constraint(equalTo: v.centerYAnchor), dot.centerYAnchor.constraint(equalTo: v.centerYAnchor)]
            }
            NSLayoutConstraint.activate(cons)
            v.toolTip = s.device.map { "\($0): \(s.folder)" } ?? shortPath(s.folder)
            if s.isOffline { v.alphaValue = 0.45 }
            return v
        }
    }

    private func joinCell(_ j: JoinRequest) -> NSView {
        let v = NSView()
        v.wantsLayer = true
        v.layer?.cornerRadius = 6
        v.layer?.backgroundColor = Theme.accent.withAlphaComponent(0.10).cgColor
        let icon = NSImageView(image: Theme.icon("desktopcomputer", j.system)!)
        icon.contentTintColor = Theme.accent
        icon.translatesAutoresizingMaskIntoConstraints = false
        let name = label(j.name, .body, weight: .medium)
        name.lineBreakMode = .byTruncatingTail
        let sub = label(j.detail ?? j.system, .caption, color: .secondaryLabelColor)
        sub.lineBreakMode = .byTruncatingTail
        let digits = label(j.digits ?? "", .body)
        digits.font = .monospacedSystemFont(ofSize: 17, weight: .semibold)
        digits.setAccessibilityIdentifier("join.digits.\(j.name)")
        let confirm = label((j.digits ?? "").isEmpty ? "" : "Approve only if this computer shows the same digits.",
                            .caption, color: .secondaryLabelColor, lines: 2)
        let busy = deciding.contains(j.id)
        let approve = ActionButton("Approve", prominent: true) { [weak self] in self?.decide(j, "approve") }
        let ignore = ActionButton("Ignore") { [weak self] in self?.decide(j, "ignore") }
        for b in [approve, ignore] { b.controlSize = .small; b.font = Theme.font(.caption); b.isEnabled = !busy }
        approve.setAccessibilityIdentifier("join.approve.\(j.name)")
        ignore.setAccessibilityIdentifier("join.ignore.\(j.name)")
        approve.toolTip = "Let \(j.name) send its sessions to your brain"
        ignore.toolTip = "Do not let \(j.name) join (you can Unignore it in Settings > Change the brain…)"
        for x in [icon, name, sub, digits, confirm] as [NSView] { x.translatesAutoresizingMaskIntoConstraints = false }
        [icon, name, sub, digits, confirm, approve, ignore].forEach { v.addSubview($0) }
        v.setAccessibilityElement(true)
        v.setAccessibilityRole(.group)
        v.setAccessibilityLabel(j.title)
        v.toolTip = j.title
        NSLayoutConstraint.activate([
            icon.leadingAnchor.constraint(equalTo: v.leadingAnchor, constant: 8),
            icon.centerYAnchor.constraint(equalTo: name.centerYAnchor),
            icon.widthAnchor.constraint(equalToConstant: 15), icon.heightAnchor.constraint(equalToConstant: 15),
            name.leadingAnchor.constraint(equalTo: icon.trailingAnchor, constant: 6),
            name.topAnchor.constraint(equalTo: v.topAnchor, constant: 6),
            name.trailingAnchor.constraint(lessThanOrEqualTo: v.trailingAnchor, constant: -8),
            sub.leadingAnchor.constraint(equalTo: name.leadingAnchor),
            sub.topAnchor.constraint(equalTo: name.bottomAnchor, constant: 1),
            sub.trailingAnchor.constraint(lessThanOrEqualTo: v.trailingAnchor, constant: -8),
            digits.leadingAnchor.constraint(equalTo: name.leadingAnchor),
            digits.topAnchor.constraint(equalTo: sub.bottomAnchor, constant: 3),
            confirm.leadingAnchor.constraint(equalTo: name.leadingAnchor),
            confirm.topAnchor.constraint(equalTo: digits.bottomAnchor, constant: 0),
            confirm.trailingAnchor.constraint(lessThanOrEqualTo: v.trailingAnchor, constant: -8),
            approve.leadingAnchor.constraint(equalTo: name.leadingAnchor),
            approve.bottomAnchor.constraint(equalTo: v.bottomAnchor, constant: -6),
            ignore.leadingAnchor.constraint(equalTo: approve.trailingAnchor, constant: 6),
            ignore.centerYAnchor.constraint(equalTo: approve.centerYAnchor),
        ])
        for x in [sub, confirm] { x.setContentCompressionResistancePriority(.defaultLow, for: .horizontal) }
        return v
    }

    private func confirmCell(_ p: PendingConfirm) -> NSView {
        let v = NSView()
        v.wantsLayer = true
        v.layer?.cornerRadius = 6
        v.layer?.backgroundColor = Theme.accent.withAlphaComponent(0.10).cgColor
        let what = label("Asked by a session or script: \(p.label)", .caption, lines: 3)
        let confirm = ActionButton("Confirm…", prominent: true) { [weak self] in
            LocalAuth.shared.confirm(p, done: { _ in Toast.show("Done: \(p.label)") }, fail: { message in
                if message.hasPrefix("Not confirmed") { Toast.show(message) } else { Toast.error(message) }
            })
            self?.reload()
        }
        let cancel = ActionButton("Cancel") { [weak self] in
            LocalAuth.shared.cancel(p)
            self?.reload()
        }
        for b in [confirm, cancel] { b.controlSize = .small; b.font = Theme.font(.caption) }
        confirm.setAccessibilityIdentifier("confirm.ok.\(p.action)")
        cancel.setAccessibilityIdentifier("confirm.cancel.\(p.action)")
        confirm.toolTip = "Touch ID or your password, then Thoth will \(p.label)"
        for x in [what, confirm, cancel] as [NSView] { x.translatesAutoresizingMaskIntoConstraints = false; v.addSubview(x) }
        v.setAccessibilityElement(true)
        v.setAccessibilityRole(.group)
        v.setAccessibilityLabel("Needs your confirmation: \(p.label)")
        NSLayoutConstraint.activate([
            what.leadingAnchor.constraint(equalTo: v.leadingAnchor, constant: 8),
            what.topAnchor.constraint(equalTo: v.topAnchor, constant: 6),
            what.trailingAnchor.constraint(lessThanOrEqualTo: v.trailingAnchor, constant: -8),
            confirm.leadingAnchor.constraint(equalTo: what.leadingAnchor),
            confirm.bottomAnchor.constraint(equalTo: v.bottomAnchor, constant: -6),
            cancel.leadingAnchor.constraint(equalTo: confirm.trailingAnchor, constant: 6),
            cancel.centerYAnchor.constraint(equalTo: confirm.centerYAnchor),
        ])
        what.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return v
    }

    private func decide(_ j: JoinRequest, _ decision: String) {
        guard deciding.insert(j.id).inserted else { return }
        reload()
        Backend.shared.send("setupCloudDevice", ["id": j.id, "decision": decision, "digits": j.digits ?? ""], fail: { [weak self] message in
            self?.deciding.remove(j.id)
            self?.reload()
            Toast.error(message)
        }, done: { _ in
            Toast.show(decision == "approve" ? "\(j.name) can join now" : "\(j.name) is ignored")
        })
    }

    func tableView(_ tableView: NSTableView, rowViewForRow row: Int) -> NSTableRowView? {
        let rv = NSTableRowView()
        switch rows[row] {
        case .nav(let p, _, _): rv.setAccessibilityIdentifier(navID(p))
        case .session(let s): rv.setAccessibilityIdentifier("session.\(s.name)")
        case .header(let t): rv.setAccessibilityIdentifier("header.\(t)")
        case .device(let device, _, _): rv.setAccessibilityIdentifier("sidebar.device.\(device)")
        case .join, .confirm: break
        }
        return rv
    }

    @objc private func rowDoubleClicked() {
        let row = table.clickedRow
        guard !selecting, row >= 0, row < rows.count, case .session(let s) = rows[row] else { return }
        DispatchQueue.main.async { [weak self] in self?.beginRename(s) }
    }

    func beginRename(_ s: Session) {
        guard InlineRename.allowed(s), renaming == nil, isViewLoaded else { return }
        let field = InlineRenameField(s)
        field.stringValue = pendingNames[s.id] ?? s.name
        field.delegate = self
        reload()
        renaming = field
        reloadWaiting = false
        if let row = rows.firstIndex(where: { if case .session(let x) = $0 { return x.id == s.id } else { return false } }) {
            suppress = true
            table.reloadData(forRowIndexes: [row], columnIndexes: [0])
            _ = table.view(atColumn: 0, row: row, makeIfNecessary: true)
            select(selectedPage)
            suppress = false
        }
        guard field.window != nil else { renaming = nil; return }
        field.window?.makeFirstResponder(field)
        field.currentEditor()?.selectAll(nil)
    }

    private func endRename(commit: Bool) {
        guard let field = renaming else { return }
        renaming = nil
        let draft = field.currentEditor()?.string ?? field.stringValue
        field.delegate = nil
        if commit, let s = Backend.shared.sessions.first(where: { $0.id == field.sessionId }),
           let name = InlineRename.nameToCommit(draft: draft, current: pendingNames[s.id] ?? s.name) {
            pendingNames[s.id] = SessionMenu.keptName(name)
            InlineRename.send(s, name) { [weak self] in
                self?.pendingNames[s.id] = nil
                self?.reload()
            }
        }
        if view.window?.firstResponder === field.currentEditor() { view.window?.makeFirstResponder(table) }
        reloadWaiting = false
        reload()
    }

    @objc private func rowClicked() {
        if renaming != nil { return }
        let row = table.clickedRow
        guard row >= 0, row < rows.count, case .session(let s) = rows[row] else { return }
        if selecting {
            if tickable(s) { toggle(s.id) }
            return
        }
        DispatchQueue.main.async { [weak self] in self?.onClickSession?(s.id) }
    }

    func tableViewSelectionDidChange(_ notification: Notification) {
        guard !suppress, table.selectedRow >= 0 else { return }
        if selecting { return }
        switch rows[table.selectedRow] {
        case .nav(let p, _, _): selectedPage = p; onSelect?(p)
        case .session(let s): selectedPage = .session(s.id); onSelect?(.session(s.id))
        case .header, .device, .join, .confirm: break
        }
    }
}

extension SidebarViewController: NSTextFieldDelegate {
    func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
        guard control === renaming, !textView.hasMarkedText() else { return false }
        switch InlineRename.action(for: commandSelector) {
        case .commit: endRename(commit: true); return true
        case .cancel: endRename(commit: false); return true
        case .passThrough: return false
        }
    }

    func controlTextDidEndEditing(_ obj: Notification) {
        guard let field = obj.object as? InlineRenameField, field === renaming else { return }
        endRename(commit: true)
    }
}

extension SidebarViewController: NSMenuDelegate {
    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        let row = table.clickedRow
        if row >= 0, case .device(let device, _, let peer) = rows[row] {
            let item = NSMenuItem(title: "Update \(device)", action: peer?.showsUpdateButton == true ? #selector(updateDevice(_:)) : nil, keyEquivalent: "")
            item.target = self
            item.representedObject = device
            item.setAccessibilityIdentifier("sidebar.device.\(device).update")
            menu.addItem(item)
            let many = PeerInfo.updateAllCount(Backend.shared.peers)
            if many > 0 {
                let all = NSMenuItem(title: "Update All (\(many))", action: #selector(updateAll(_:)), keyEquivalent: "")
                all.target = self
                all.setAccessibilityIdentifier("sidebar.device.updateAll")
                menu.addItem(all)
            }
            return
        }
        guard row >= 0, case .session(let s) = rows[row] else { return }
        let m = SessionMenu.make(for: s, open: { [weak self] in self?.onSelect?(.session(s.id)) },
                                 rename: { [weak self] in DispatchQueue.main.async { self?.beginRename(s) } })
        for item in m.items { m.removeItem(item); menu.addItem(item) }
        addGroupItems(menu, s, row: row)
    }

    private func addGroupItems(_ menu: NSMenu, _ s: Session, row: Int) {
        let kinds: [SidebarMenu.Kind] = rows.map { if case .session(let x) = $0 { return .session(x.id) } else { return .other } }
        let ids = SidebarMenu.group(at: row, kinds: kinds)
        if sections.indices.contains(row), sections[row] != nil {
            menu.addItem(.separator())
            for (title, move) in [("Move to Top", SidebarMenu.Move.top), ("Move Up", .up), ("Move Down", .down)] {
                let next = SidebarMenu.moved(s.id, move, in: ids)
                menu.addItem(SidebarMenu.item(title, enabled: next != nil) { [weak self] in
                    guard let self, let next else { return }
                    self.manualOrder = SidebarOrder.save(section: next, into: self.manualOrder)
                    SidebarOrder.store(self.manualOrder)
                    self.reload()
                })
            }
        }
        guard !s.isPending else { return }
        let isPinned = pinned.contains(s.id)
        menu.addItem(.separator())
        menu.addItem(SidebarMenu.item(isPinned ? "Unpin Session" : "Pin Session") { [weak self] in
            guard let self else { return }
            self.pinned = SidebarPins.toggled(s.id, in: self.pinned)
            SidebarPins.store(self.pinned)
            self.reload()
        })
        let n = SidebarMenu.neighbours(of: s.id, in: ids)
        let byId = Dictionary(Backend.shared.sessions.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        menu.addItem(.separator())
        for (title, list) in [("Close Other Sessions", n.others), ("Close Sessions Below", n.below), ("Close Sessions Above", n.above)] {
            let targets = SidebarPins.closable(list, pinned: pinned).compactMap { byId[$0] }.filter { !$0.isOffline || $0.isPending }
            menu.addItem(SidebarMenu.item(title, enabled: !targets.isEmpty) { _ = Closing.request(targets, many: true) })
        }
        menu.addItem(.separator())
        menu.addItem(SidebarMenu.item("Copy Session ID") {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(s.id, forType: .string)
        })
    }
}

extension SidebarViewController {
    @objc func updateDevice(_ sender: NSMenuItem) {
        guard let d = sender.representedObject as? String else { return }
        Backend.shared.post("updateHelper", ["device": d, "updateId": SessionMenu.newFetchId()])
    }

    @objc func updateAll(_ sender: NSMenuItem) {
        Backend.shared.post("updateAll", [:])
    }

    @objc func updateDeviceButton(_ sender: NSButton) {
        guard let d = sender.identifier?.rawValue else { return }
        sender.isEnabled = false
        sender.alphaValue = 0.5
        Backend.shared.post("updateHelper", ["device": d, "updateId": SessionMenu.newFetchId()])
    }
}

func navID(_ p: Page) -> String {
    switch p {
    case .home: return "nav.home"
    case .sessions: return "nav.sessions"
    case .everywhere: return "nav.everywhere"
    case .settings, .setup: return "nav.settings"
    case .session(let id): return "nav.session.\(id)"
    }
}

enum LastPage {
    private static let key = "lastPage"

    static func save(_ p: Page) {
        let v: [String: String]
        switch p {
        case .home: v = ["page": "home"]
        case .sessions: v = ["page": "sessions"]
        case .everywhere: v = ["page": "everywhere"]
        case .settings, .setup: v = ["page": "settings"]
        case .session(let id):
            let known = Backend.shared.session(id)?.sid ?? ""
            v = ["page": "session", "id": id, "sid": !known.isEmpty ? known : (saved["id"] == id ? saved["sid"] ?? "" : "")]
        }
        UserDefaults.standard.set(v, forKey: key)
    }

    private static var saved: [String: String] { UserDefaults.standard.dictionary(forKey: key) as? [String: String] ?? [:] }

    static func load() -> Page {
        let v = saved
        switch v["page"] {
        case "sessions": return .sessions
        case "everywhere": return .everywhere
        case "settings": return .settings
        case "session": if let id = v["id"], id.hasPrefix("@") { return .session(id) }
        default: break
        }
        return .home
    }

    static func savedSid(_ id: String) -> String? {
        let v = saved
        guard v["id"] == id, let sid = v["sid"], !sid.isEmpty else { return nil }
        return sid
    }
}
