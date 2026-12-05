import AppKit
import UserNotifications

enum NoticeRule {
    struct Notice: Equatable {
        let id: String
        let title: String
        let subtitle: String
        let body: String
        let needs: Bool
        let choices: [Choice]
        let key: String

        init(id: String, title: String, subtitle: String = "", body: String, needs: Bool, choices: [Choice] = [], key: String = "") {
            self.id = id; self.title = title; self.subtitle = subtitle; self.body = body
            self.needs = needs; self.choices = choices; self.key = key
        }
    }

    enum Place: Equatable { case system, none }

    static func key(_ s: Session) -> String {
        guard s.state == "needs" else { return s.state }
        if s.waits?.kind == "draft" { return "needs\u{1}draft" }
        return ([s.state, s.question, s.ask?.tool ?? "", s.ask?.detail ?? ""] + s.options.map { "\($0.n) \($0.label)" })
            .joined(separator: "\u{1}")
    }

    static func notice(_ s: Session, prev: String?, agent: String) -> Notice? {
        guard let prev, !s.isOffline, prev != key(s) else { return nil }
        let k = key(s)
        if s.state == "needs" {
            return Notice(id: s.id, title: "\(s.name) needs you", subtitle: subtitle(s, agent: agent), body: body(s, agent: agent),
                          needs: true, choices: choices(s), key: k)
        }
        if prev == "working" && s.state == "idle" {
            let reply = s.last.trimmingCharacters(in: .whitespacesAndNewlines)
            return Notice(id: s.id, title: "\(s.name) is done", subtitle: subtitle(s, agent: agent),
                          body: reply.isEmpty ? "\(agent) finished its turn." : reply, needs: false, key: k)
        }
        return nil
    }

    static let maxChoices = 4

    static func choices(_ s: Session) -> [Choice] {
        guard let ask = s.ask, ask.question == true, let labels = ask.labels, !labels.isEmpty else { return [] }
        return Array(s.options.filter { o in labels.contains { o.label == $0 || o.label.hasPrefix($0 + " ") } }.prefix(maxChoices))
    }

    static func subtitle(_ s: Session, agent: String) -> String {
        var parts = [(s.folder as NSString).lastPathComponent]
        if s.isOtherAgent { parts.append(agent) }
        if let d = s.device, !d.isEmpty { parts.append(d) }
        return parts.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    static func body(_ s: Session, agent: String) -> String {
        if let ask = s.ask, ask.isPermission, !ask.tool.isEmpty {
            return "\(agent) asks to use \(ask.tool). Open the session to see what it runs."
        }
        if !s.options.isEmpty && s.ask?.question != true { return "\(agent) is waiting for your choice. Open the session to see what it asks." }
        if s.question.isEmpty, let ask = s.ask, ask.question == true, !ask.detail.isEmpty { return ask.detail }
        return s.question.isEmpty ? "\(agent) is waiting for your choice." : s.question
    }

    static func place(looking: Bool, openSession: String?, id: String) -> Place {
        looking && openSession == id ? .none : .system
    }

    static func takeBack(state: String?, looking: Bool, openSession: String?, id: String) -> Bool {
        state != "needs" || (looking && openSession == id)
    }

    static let doneWait: TimeInterval = 3
    static func doneReady(last: String, atTurnStart: String?, waited: TimeInterval) -> Bool {
        waited >= doneWait || atTurnStart == nil || last != atTurnStart
    }

    static func badge(_ sessions: [Session]) -> String? {
        let n = sessions.filter { $0.state == "needs" && !$0.isOffline }.count
        return n > 0 ? String(n) : nil
    }
}

enum NoticePrefs {
    static let needsKey = "notices.needs", doneKey = "notices.done", soundKey = "notices.sound", badgeKey = "notices.badge"
    private static func flag(_ k: String) -> Bool { UserDefaults.standard.object(forKey: k) as? Bool ?? true }
    static var needs: Bool { flag(needsKey) }
    static var done: Bool { flag(doneKey) }
    static var sound: Bool { flag(soundKey) }
    static var badge: Bool { flag(badgeKey) }
    static func set(_ k: String, _ on: Bool) { UserDefaults.standard.set(on, forKey: k) }

    static func wants(_ n: NoticeRule.Notice) -> Bool { n.needs ? needs : done }
}

enum SystemNotice {
    static func identifier(_ id: String) -> String { "session-" + id }

    static let openAction = "open"
    static let replyAction = "reply"
    static func chooseAction(_ n: Int) -> String { "choose-\(n)" }
    static func choice(of action: String) -> Int? {
        action.hasPrefix("choose-") ? Int(action.dropFirst("choose-".count)) : nil
    }

    static func categoryId(_ n: NoticeRule.Notice) -> String {
        if !n.needs { return "thoth.done" }
        if n.choices.isEmpty { return "thoth.needs" }
        return "thoth.choose." + stableHash(n.choices.map { "\($0.n)=\($0.label)" }.joined(separator: "\u{1}"))
    }

    enum Click: Equatable { case choose(Int), send(String), open }

    static func decide(action: String, key: String, current: Session?, reply: String? = nil) -> Click {
        guard let s = current else { return .open }
        let now = NoticeRule.key(s)
        if let n = choice(of: action) {
            return now == key && NoticeRule.choices(s).contains { $0.n == n } ? .choose(n) : .open
        }
        if action == replyAction {
            let text = (reply ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return !text.isEmpty && now == key && s.state == "idle" ? .send(text) : .open
        }
        return .open
    }

    struct Action: Equatable {
        let id: String
        let title: String
        let reply: Bool
    }

    static func actions(_ n: NoticeRule.Notice) -> [Action] {
        if !n.needs { return [Action(id: replyAction, title: "Reply", reply: true), Action(id: openAction, title: "Open", reply: false)] }
        return n.choices.map { Action(id: chooseAction($0.n), title: String($0.label.prefix(60)), reply: false) }
            + [Action(id: openAction, title: "Open", reply: false)]
    }

    static func category(_ n: NoticeRule.Notice, agent: String) -> UNNotificationCategory {
        let list: [UNNotificationAction] = actions(n).map { a in
            if a.reply {
                return UNTextInputNotificationAction(identifier: a.id, title: a.title, options: [.authenticationRequired],
                                                     textInputButtonTitle: "Send", textInputPlaceholder: "Message \(agent)…")
            }
            return UNNotificationAction(identifier: a.id, title: a.title, options: a.id == openAction ? [.foreground] : [.authenticationRequired])
        }
        return UNNotificationCategory(identifier: categoryId(n), actions: list, intentIdentifiers: [], options: [])
    }

    static func content(_ n: NoticeRule.Notice, sound: Bool) -> UNMutableNotificationContent {
        let c = UNMutableNotificationContent()
        c.title = n.title
        c.subtitle = n.subtitle
        c.body = String(n.body.prefix(240))
        c.threadIdentifier = identifier(n.id)
        c.categoryIdentifier = categoryId(n)
        c.userInfo = ["id": n.id, "key": n.key]
        if sound { c.sound = .default }
        c.interruptionLevel = n.needs ? .active : .passive
        return c
    }

    static func stableHash(_ s: String) -> String {
        var h: UInt64 = 1469598103934665603
        for b in s.utf8 { h = (h ^ UInt64(b)) &* 1099511628211 }
        return String(h, radix: 16)
    }
}

enum NoticeStatus {
    static func text(authorized: Bool, denied: Bool, alertsOff: Bool) -> (message: String, showButton: Bool) {
        if denied { return ("Notifications are off for Thoth in System Settings, so you get none.", true) }
        if authorized && alertsOff { return ("Thoth may notify you, but its banners are off in System Settings.", true) }
        if authorized { return ("Notifications are on.", false) }
        return ("macOS asks you once whether Thoth may send notifications.", true)
    }
}
