import Foundation

enum States {
    static func folderOrder(_ items: [Session]) -> [Session] {
        items.sorted { a, b in
            if a.sessionState.rank != b.sessionState.rank { return a.sessionState.rank < b.sessionState.rank }
            if a.activity != b.activity { return a.activity > b.activity }
            return a.id < b.id
        }
    }

    static func toastSeconds(_ text: String) -> Double {
        min(10, max(3, 3 + (Double(text.count - 40) / 15).rounded(.up)))
    }

    static func firstUse(loaded: Bool, sessions: Int, requests: Int) -> Bool { loaded && sessions == 0 && requests == 0 }
}
