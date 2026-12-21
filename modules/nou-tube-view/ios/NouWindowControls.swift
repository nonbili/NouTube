import UIKit

/// iPadOS 26 draws the close/minimize/zoom controls over the top-left corner of
/// a resizable window, inside the safe area. UIKit reports how far content has
/// to move to clear them only through corner-adapted layout regions, which the
/// React Native safe area does not read. A transparent probe view spanning the
/// window measures that and reports the extra inset beyond the safe area.
final class NouWindowControls {
  static let shared = NouWindowControls()

  var onChange: (([String: Double]) -> Void)?
  private(set) var insets: [String: Double] = ["top": 0, "left": 0, "right": 0]
  private weak var probe: UIView?

  /// Must run on the main thread.
  func install() {
    guard #available(iOS 26.0, *) else { return }
    guard let window = Self.keyWindow() else { return }
    if let probe, probe.window === window { return }
    probe?.removeFromSuperview()
    let view = NouWindowControlsProbe(frame: window.bounds)
    view.onChange = { [weak self] insets in
      guard let self, insets != self.insets else { return }
      self.insets = insets
      self.onChange?(insets)
    }
    window.addSubview(view)
    probe = view
    view.layoutIfNeeded()
    view.report()
  }

  private static func keyWindow() -> UIWindow? {
    let windows = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap { $0.windows }
    return windows.first { $0.isKeyWindow } ?? windows.first
  }
}

@available(iOS 26.0, *)
private final class NouWindowControlsProbe: UIView {
  var onChange: (([String: Double]) -> Void)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    autoresizingMask = [.flexibleWidth, .flexibleHeight]
    isUserInteractionEnabled = false
    backgroundColor = .clear
    isAccessibilityElement = false
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    report()
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    report()
  }

  func report() {
    let safe = safeAreaInsets
    let horizontal = edgeInsets(for: .safeArea(cornerAdaptation: .horizontal))
    let vertical = edgeInsets(for: .safeArea(cornerAdaptation: .vertical))
    let top = max(0, vertical.top - safe.top)
    // Full screen still adapts a few points sideways for the rounded display
    // corners. Only the window controls add a band at the top, so without one
    // there is nothing to clear.
    guard top > 0 else {
      onChange?(["top": 0, "left": 0, "right": 0])
      return
    }
    onChange?([
      "top": Double(top),
      "left": Double(max(0, horizontal.left - safe.left)),
      "right": Double(max(0, horizontal.right - safe.right)),
    ])
  }
}
