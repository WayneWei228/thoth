import CoreGraphics

enum SidebarWidth {
    static let minimum: CGFloat = 240
    static let cap: CGFloat = 600

    static func maximum(windowWidth: CGFloat) -> CGFloat {
        max(minimum, min(cap, (windowWidth / 3).rounded(.down)))
    }
}
