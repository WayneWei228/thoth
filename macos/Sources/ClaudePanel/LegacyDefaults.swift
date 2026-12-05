import Foundation

enum LegacyDefaults {
    static let doneKey = "CCPanelLegacyDefaultsMigrated"

    @discardableResult
    static func migrate() -> Int {
        let d = UserDefaults.standard
        guard let own = Bundle.main.bundleIdentifier,
              let legacy = Bundle.main.object(forInfoDictionaryKey: "CCPanelLegacyDefaults") as? String,
              !legacy.isEmpty, legacy != own, !d.bool(forKey: doneKey) else { return 0 }
        let old = d.persistentDomain(forName: legacy) ?? [:]
        let mine = d.persistentDomain(forName: own) ?? [:]
        var copied = 0
        for (key, value) in old where mine[key] == nil {
            d.set(value, forKey: key)
            copied += 1
        }
        d.set(true, forKey: doneKey)
        return copied
    }
}
