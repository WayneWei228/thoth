import AppKit
import SwiftTerm

enum TestDriver {
    private static var source: DispatchSourceFileSystemObject?
    private static let queue = DispatchQueue(label: "thoth.testdriver")
    static var folder = URL(fileURLWithPath: "/nonexistent")

    private static func plist(_ key: String) -> String? {
        (Bundle.main.object(forInfoDictionaryKey: key) as? String).flatMap { $0.isEmpty ? nil : $0 }
    }

    static var enabled: Bool { plist("CCPanelInstance") != nil && plist("CCPanelHome") != nil }

    static var running: Bool { source != nil }

    static func start() {
        guard enabled, source == nil, let home = plist("CCPanelHome") else { return }
        folder = URL(fileURLWithPath: home).appendingPathComponent("driver")
        guard prepare(folder) else { return }
        let fd = open(folder.path, O_EVTONLY)
        guard fd >= 0 else { return }
        let s = DispatchSource.makeFileSystemObjectSource(fileDescriptor: fd, eventMask: .write, queue: queue)
        s.setEventHandler { onMain { runPending(in: folder) } }
        s.setCancelHandler { close(fd) }
        s.resume()
        source = s
        runPending(in: folder)
    }

    static func prepare(_ dir: URL) -> Bool {
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        var st = stat()
        guard lstat(dir.path, &st) == 0, (st.st_mode & S_IFMT) == S_IFDIR, st.st_uid == getuid() else { return false }
        return chmod(dir.path, 0o700) == 0
    }

    private static func writeNew(_ data: Data, to url: URL) -> Bool {
        try? FileManager.default.removeItem(at: url)
        return (try? data.write(to: url, options: .withoutOverwriting)) != nil
    }

    private static func onMain(_ fn: @escaping () -> Void) {
        CFRunLoopPerformBlock(CFRunLoopGetMain(), CFRunLoopMode.commonModes.rawValue, fn)
        CFRunLoopWakeUp(CFRunLoopGetMain())
    }

    static func runPending(in dir: URL) {
        let folder = dir
        let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        for n in names.sorted() where n.hasSuffix(".cmd.json") {
            let url = folder.appendingPathComponent(n)
            guard let data = try? Data(contentsOf: url) else { continue }
            try? FileManager.default.removeItem(at: url)
            let cmd = (try? JSONSerialization.jsonObject(with: data)) as? [String: String]
            let out = cmd.map(run) ?? fail("bad command: a JSON object of strings is expected")
            let base = String(n.dropLast(".cmd.json".count))
            let tmp = folder.appendingPathComponent(base + ".out.tmp")
            if let d = try? JSONSerialization.data(withJSONObject: out), writeNew(d, to: tmp) {
                let dest = folder.appendingPathComponent(base + ".out.json")
                try? FileManager.default.removeItem(at: dest)
                try? FileManager.default.moveItem(at: tmp, to: dest)
            }
        }
    }

    static func run(_ cmd: [String: String]) -> [String: Any] {
        switch cmd["op"] ?? "" {
        case "click":
            guard let v = view(id: cmd["id"] ?? "") as? NSControl else { return fail("no control #\(cmd["id"] ?? "")") }
            guard v.isEnabled else { return fail("control #\(cmd["id"] ?? "") is disabled") }
            later { v.performClick(nil) }
            return ["ok": true]
        case "clickTitle":
            let t = cmd["title"] ?? ""
            guard let b = buttons().first(where: { $0.title == t }) else { return fail("no button \"\(t)\"") }
            later { b.performClick(nil) }
            return ["ok": true]
        case "clickRow":
            let p = cmd["prefix"] ?? ""
            for t in all(NSTableView.self) {
                for r in 0..<t.numberOfRows {
                    guard let cell = t.view(atColumn: 0, row: r, makeIfNecessary: true),
                          texts(in: cell).first?.hasPrefix(p) == true else { continue }
                    t.scrollRowToVisible(r)
                    if let box = checkBox(in: cell) {
                        later { box.performClick(nil) }
                        return ["ok": true, "via": "checkbox"]
                    }
                    guard t.delegate?.tableView?(t, shouldSelectRow: r) ?? true else {
                        return fail("row \"\(p)\" cannot be selected")
                    }
                    later {
                        t.window?.makeFirstResponder(t)
                        t.selectRowIndexes(IndexSet(integer: r), byExtendingSelection: false)
                        (t as? SidebarTable)?.drivenRow = r
                        if let a = t.action { t.sendAction(a, to: t.target) }
                        (t as? SidebarTable)?.drivenRow = nil
                    }
                    return ["ok": true, "via": "select"]
                }
            }
            return fail("no row starting with \"\(p)\"")
        case "doubleClickRow":
            let p = cmd["prefix"] ?? ""
            for t in all(NSTableView.self) {
                for r in 0..<t.numberOfRows {
                    guard let cell = t.view(atColumn: 0, row: r, makeIfNecessary: true),
                          texts(in: cell).first?.hasPrefix(p) == true, let w = t.window else { continue }
                    t.scrollRowToVisible(r)
                    let target = firstText(in: cell) ?? cell
                    let point = target.convert(NSPoint(x: min(20, target.bounds.midX), y: target.bounds.midY), to: nil)
                    later { postClicks(at: point, in: w, count: 2) }
                    return ["ok": true]
                }
            }
            return fail("no row starting with \"\(p)\"")
        case "exists":
            return ["ok": true, "exists": view(id: cmd["id"] ?? "") != nil]
        case "value":
            guard let v = view(id: cmd["id"] ?? "") else { return fail("no view #\(cmd["id"] ?? "")") }
            let stated = (v as? NSButton)?.accessibilityValue() as? String
            return ["ok": true, "value": stated ?? (v as? NSControl)?.stringValue ?? v.accessibilityValue() as? String ?? ""]
        case "texts":
            var r: [String: [String]] = [:]
            for w in NSApp.windows where w.isVisible { r[w.title.isEmpty ? "#\(w.windowNumber)" : w.title, default: []] += texts(in: w.contentView) }
            return ["ok": true, "texts": r]
        case "shot":
            guard let name = cmd["name"], !name.isEmpty, !name.contains("/"), !name.hasPrefix(".") else { return fail("no name") }
            let path = TestDriver.folder.appendingPathComponent(name).path
            var files: [String] = []
            for (i, w) in NSApp.windows.filter({ $0.isVisible }).enumerated() {
                guard let v = w.contentView?.superview ?? w.contentView,
                      let rep = v.bitmapImageRepForCachingDisplay(in: v.bounds) else { continue }
                v.cacheDisplay(in: v.bounds, to: rep)
                let f = "\(path)-\(i).png"
                if let png = rep.representation(using: .png, properties: [:]), writeNew(png, to: URL(fileURLWithPath: f)) { files.append(f) }
            }
            return ["ok": true, "files": files]
        case "layout":
            guard let v = view(id: cmd["id"] ?? ""), let c = v.window?.contentView else { return fail("no view #\(cmd["id"] ?? "")") }
            let f = v.convert(v.bounds, to: c)
            return ["ok": true, "x": Double(f.minX), "y": Double(c.isFlipped ? f.minY : c.bounds.height - f.maxY),
                    "width": Double(f.width), "height": Double(f.height), "visibleHeight": Double(v.visibleRect.height),
                    "windowWidth": Double(c.bounds.width), "windowHeight": Double(c.bounds.height),
                    "inScroll": v.enclosingScrollView != nil, "clipped": clipped(v)]
        case "select":
            let id = cmd["id"] ?? "", label = cmd["label"] ?? ""
            guard let s = view(id: id) as? NSSegmentedControl else { return fail("no segmented control #\(id)") }
            guard let i = (0..<s.segmentCount).first(where: { s.label(forSegment: $0) == label }) else { return fail("no segment \"\(label)\" in #\(id)") }
            later {
                s.selectedSegment = i
                if let a = s.action { s.sendAction(a, to: s.target) }
            }
            return ["ok": true]
        case "resize":
            guard let app = AppDelegate.shared, let main = app.window, let w = main.window else { return fail("no main window") }
            let size = NSSize(width: Double(cmd["width"] ?? "") ?? 0, height: Double(cmd["height"] ?? "") ?? 0)
            guard size.width > 0, size.height > 0 else { return fail("no size") }
            w.setContentSize(size)
            let got = w.contentView?.bounds.size ?? .zero
            return ["ok": true, "width": Double(got.width), "height": Double(got.height)]
        case "notice":
            let did = AppDelegate.shared.answerNotice(id: cmd["id"] ?? "", key: cmd["key"] ?? "", action: cmd["action"] ?? "",
                                                      reply: cmd["reply"])
            return ["ok": true, "did": did]
        case "settings":
            later { AppDelegate.shared.showSettings() }
            return ["ok": true]
        case "key":
            var main = AppDelegate.shared?.window?.window
            if let id = cmd["id"] {
                guard let v = view(id: id), let vw = v.window else { return fail("no view #\(id)") }
                if (v as? NSControl)?.currentEditor() == nil, !vw.makeFirstResponder(v) { return fail("#\(id) takes no focus") }
                main = vw
            }
            guard let w = main else { return fail("no main window") }
            let named: [String: (UInt16, Int)] = ["down": (125, NSDownArrowFunctionKey), "up": (126, NSUpArrowFunctionKey), "return": (36, 13), "escape": (53, 27)]
            var keys: [(UInt16, String)] = []
            if let k = cmd["key"] {
                guard let n = named[k], let u = UnicodeScalar(n.1) else { return fail("unknown key \(k)") }
                keys = [(n.0, String(Character(u)))]
            } else {
                keys = (cmd["text"] ?? "").map { (0, String($0)) }
            }
            for (code, c) in keys {
                guard let e = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                               windowNumber: w.windowNumber, context: nil, characters: c, charactersIgnoringModifiers: c,
                                               isARepeat: false, keyCode: code) else { return fail("no event") }
                w.sendEvent(e)
            }
            return ["ok": true]
        case "focus":
            guard let w = AppDelegate.shared?.window?.window else { return fail("no main window") }
            var r: [String: Any] = ["ok": true, "class": w.firstResponder.map { String(describing: type(of: $0)) } ?? ""]
            var v = w.firstResponder as? NSView
            while let x = v, x.accessibilityIdentifier().isEmpty { v = x.superview }
            r["id"] = v?.accessibilityIdentifier() ?? ""
            if let t = w.firstResponder as? NSTextView {
                r["string"] = t.string
                r["caret"] = t.selectedRange().location
                r["selectionLength"] = t.selectedRange().length
            }
            return r
        case "termText":
            guard let v = view(id: cmd["id"] ?? "") as? TerminalView else { return fail("no terminal #\(cmd["id"] ?? "")") }
            let t = v.getTerminal()
            let lines = (0..<t.rows).map { t.getLine(row: $0)?.translateToString(trimRight: true) ?? "" }
            var r: [String: Any] = ["ok": true, "lines": lines, "cols": t.cols, "rows": t.rows,
                                    "mouse": String(describing: t.mouseMode)]
            if v === RemoteTerminalHost.shared.view { r["phase"] = String(describing: RemoteTerminalHost.shared.phase) }
            return r
        case "scroll":
            guard let v = view(id: cmd["id"] ?? ""), let w = v.window else { return fail("no view #\(cmd["id"] ?? "")") }
            let mid = v.convert(NSPoint(x: v.bounds.midX, y: v.bounds.midY), to: nil)
            let onScreen = w.convertPoint(toScreen: mid)
            let h = NSScreen.screens.first?.frame.height ?? 0
            guard let cg = CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 1,
                                   wheel1: Int32(cmd["lines"] ?? "") ?? 3, wheel2: 0, wheel3: 0) else { return fail("no event") }
            cg.location = CGPoint(x: onScreen.x, y: h - onScreen.y)
            cg.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(w.windowNumber))
            cg.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(w.windowNumber))
            guard var e = NSEvent(cgEvent: cg) else { return fail("no event") }
            if e.window !== w {
                cg.location = CGPoint(x: mid.x, y: h - mid.y)
                guard let e2 = NSEvent(cgEvent: cg) else { return fail("no event") }
                e = e2
            }
            guard (e.window === w || e.window == nil), abs(e.locationInWindow.x - mid.x) < 1, abs(e.locationInWindow.y - mid.y) < 1 else {
                return fail("the event is not at the view's middle")
            }
            v.scrollWheel(with: e)
            return ["ok": true, "window": e.window === w, "x": Double(e.locationInWindow.x), "y": Double(e.locationInWindow.y),
                    "midX": Double(mid.x), "midY": Double(mid.y)]
        case "frame":
            guard let w = AppDelegate.shared?.window?.window else { return fail("no main window") }
            let want = ["x", "y", "width", "height"].compactMap { cmd[$0].flatMap(Double.init) }
            if want.count == 4 {
                let size = NSSize(width: max(want[2], w.minSize.width), height: max(want[3], w.minSize.height))
                w.setFrame(NSRect(origin: NSPoint(x: want[0], y: want[1]), size: size), display: true)
            }
            let f = w.frame
            return ["ok": true, "x": Double(f.minX), "y": Double(f.minY), "width": Double(f.width), "height": Double(f.height)]
        case "page":
            guard let app = AppDelegate.shared, let main = app.window else { return fail("no main window") }
            return ["ok": true, "page": String(describing: main.page)]
        default:
            return fail("unknown op \(cmd["op"] ?? "")")
        }
    }

    private static func later(_ fn: @escaping () -> Void) { onMain(fn) }

    private static func firstText(in root: NSView) -> NSTextField? {
        if let t = root as? NSTextField, !t.stringValue.isEmpty { return t }
        for v in root.subviews { if let t = firstText(in: v) { return t } }
        return nil
    }

    private static func postClicks(at point: NSPoint, in w: NSWindow, count: Int) {
        let start = ProcessInfo.processInfo.systemUptime
        for n in 1...count {
            for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
                let at = start + Double(n - 1) * 0.08 + (type == .leftMouseUp ? 0.03 : 0)
                if let e = NSEvent.mouseEvent(with: type, location: point, modifierFlags: [], timestamp: at, windowNumber: w.windowNumber,
                                              context: nil, eventNumber: 0, clickCount: n, pressure: type == .leftMouseDown ? 1 : 0) {
                    NSApp.postEvent(e, atStart: false)
                }
            }
        }
    }

    private static func checkBox(in root: NSView) -> NSButton? {
        var found: NSButton?
        func walk(_ v: NSView) {
            if found != nil || v.isHidden { return }
            if let b = v as? NSButton, b.isEnabled, b.cell?.accessibilityRole() == .checkBox {
                found = b; return
            }
            v.subviews.forEach(walk)
        }
        walk(root)
        return found
    }

    private static func clipped(_ root: NSView) -> Bool {
        var cut = false
        func walk(_ v: NSView) {
            if cut || v.isHidden { return }
            if let t = v as? NSTextField, let cell = t.cell, !t.stringValue.isEmpty {
                let wraps = cell.wraps
                let need = cell.cellSize(forBounds: NSRect(x: 0, y: 0, width: wraps ? t.bounds.width : .greatestFiniteMagnitude, height: .greatestFiniteMagnitude))
                if need.height > t.bounds.height + 1 || (!wraps && need.width > t.bounds.width + 1) { cut = true }
            } else if let b = v as? NSButton, let cell = b.cell, !b.title.isEmpty, cell.cellSize.width > b.bounds.width + 1 {
                cut = true
            }
            v.subviews.forEach(walk)
        }
        walk(root)
        return cut
    }

    private static func fail(_ m: String) -> [String: Any] { ["ok": false, "error": m] }

    private static func visibleViews() -> [NSView] {
        var r: [NSView] = []
        func walk(_ v: NSView) {
            if v.isHiddenOrHasHiddenAncestor { return }
            r.append(v)
            v.subviews.forEach(walk)
        }
        for w in NSApp.windows where w.isVisible {
            if let c = w.contentView { walk(c) }
            if w.styleMask.contains(.titled) { w.titlebarAccessoryViewControllers.forEach { walk($0.view) } }
        }
        return r
    }

    private static func view(id: String) -> NSView? {
        visibleViews().first { $0.accessibilityIdentifier() == id }
    }

    private static func all<T: NSView>(_: T.Type) -> [T] { visibleViews().compactMap { $0 as? T } }

    private static func buttons() -> [NSButton] { all(NSButton.self).filter(\.isEnabled) }

    private static func texts(in root: NSView?) -> [String] {
        guard let root else { return [] }
        var r: [String] = []
        func walk(_ v: NSView) {
            if v.isHidden { return }
            if let f = v as? NSTextField, !f.stringValue.isEmpty { r.append(f.stringValue) }
            if let t = v as? NSTextView, !t.string.isEmpty { r.append(t.string) }
            if let b = v as? NSButton, !b.title.isEmpty { r.append(b.title) }
            v.subviews.forEach(walk)
        }
        walk(root)
        return r
    }
}
