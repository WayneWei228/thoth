enum InputFocus: Equatable {
    case composer, terminal, changes, none

    static func target(mode: Int, composerShown: Bool) -> InputFocus {
        switch mode {
        case 0: return composerShown ? .composer : .none
        case 1: return .terminal
        default: return .changes
        }
    }
}
