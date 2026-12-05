struct InFlight {
    private(set) var keys = Set<String>()
    mutating func start(_ key: String) -> Bool { keys.insert(key).inserted }
    mutating func end(_ key: String) { keys.remove(key) }
    func has(_ key: String) -> Bool { keys.contains(key) }
}
