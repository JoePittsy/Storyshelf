import Capacitor
import UIKit

// The iOS 26 "Liquid Glass" bottom bar: a tab bar that shrinks as the page scrolls, with a now-playing mini player as its
// bottom accessory. The web code owns all state and drives this through the GlassBar plugin; below iOS 26, and on iPad, no bar
// exists and the app looks as it always did.

enum GlassBarSupport {
    /// iPad is left out: the shrinking bar isn't laid out for its wide, resizable windows.
    static var available: Bool {
        if #available(iOS 26.0, *) { return UIDevice.current.userInterfaceIdiom == .phone }
        return false
    }
}

struct NowPlaying: Equatable {
    var title: String
    var subtitle: String
    var coverUrl: String
    var playing: Bool
    var busy: Bool
    var skipBack: Int
}

protocol GlassBarControlling: AnyObject {
    func select(key: String)
    func setVisible(_ visible: Bool)
    func setNowPlaying(_ nowPlaying: NowPlaying?)
}

/// Joins the plugin (which lives on the web view's bridge) and the tab controller, which exist separately.
enum GlassBarHub {
    static weak var controller: GlassBarControlling?
    static var emit: ((String, [String: Any]) -> Void)?
}

@objc(GlassBarPlugin)
public class GlassBarPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "GlassBarPlugin"
    public let jsName = "GlassBar"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "isAvailable", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setTab", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setVisible", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setNowPlaying", returnType: CAPPluginReturnPromise),
    ]

    override public func load() {
        GlassBarHub.emit = { [weak self] name, data in self?.notifyListeners(name, data: data) }
    }

    @objc func isAvailable(_ call: CAPPluginCall) {
        call.resolve(["available": GlassBarSupport.available])
    }

    @objc func setTab(_ call: CAPPluginCall) {
        let key = call.getString("key") ?? "none"
        DispatchQueue.main.async { GlassBarHub.controller?.select(key: key) }
        call.resolve()
    }

    @objc func setVisible(_ call: CAPPluginCall) {
        let visible = call.getBool("visible") ?? false
        DispatchQueue.main.async { GlassBarHub.controller?.setVisible(visible) }
        call.resolve()
    }

    // The cover address is never logged: it can carry a session token.
    @objc func setNowPlaying(_ call: CAPPluginCall) {
        var now: NowPlaying?
        if let title = call.getString("title"), !title.isEmpty {
            now = NowPlaying(
                title: title, subtitle: call.getString("subtitle") ?? "", coverUrl: call.getString("coverUrl") ?? "",
                playing: call.getBool("playing") ?? false, busy: call.getBool("busy") ?? false,
                skipBack: call.getInt("skipBack") ?? 15)
        }
        DispatchQueue.main.async { GlassBarHub.controller?.setNowPlaying(now) }
        call.resolve()
    }
}

@available(iOS 26.0, *)
final class GlassTabController: UITabBarController, UITabBarControllerDelegate, GlassBarControlling {
    private static let keys = ["library", "series", "history", "settings", "search"]
    private let web: CAPBridgeViewController
    private let miniPlayer = MiniPlayerView()
    private lazy var accessory = UITabAccessory(contentView: miniPlayer)
    private var visible = false // hidden until the web code asks, so the sign-in page never shows the bar
    private var nowPlaying: NowPlaying?
    private var accessoryShown = false

    init(web: CAPBridgeViewController) {
        self.web = web
        super.init(nibName: nil, bundle: nil)
        func tab(_ title: String, _ symbol: String) -> UITab {
            UITab(title: title, image: UIImage(systemName: symbol), identifier: title.lowercased()) { [unowned self] _ in
                WebHostController(web: self.web)
            }
        }
        let search = UISearchTab { [unowned self] _ in WebHostController(web: self.web) }
        search.automaticallyActivatesSearch = false // the page has its own search box
        tabs = [tab("Library", "books.vertical"), tab("Series", "rectangle.stack"), tab("History", "clock"),
                tab("Settings", "gearshape"), search]
        delegate = self
        tabBarMinimizeBehavior = .onScrollDown
        view.tintColor = .label // follows the glass over bright or dark content, as the title does; not system blue
        GlassBarHub.controller = self
    }

    required init?(coder: NSCoder) { fatalError() }

    // Hiding in viewDidLoad leaves the web page's safe area still counting the bar, so wait for the view to be in a window.
    override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        if isTabBarHidden == visible { apply(animated: false) }
    }

    // MARK: Driven by the web code

    func select(key: String) {
        guard let i = Self.keys.firstIndex(of: key) else { return } // "none": keep the last tab
        if selectedTab !== tabs[i] { selectedTab = tabs[i] } // programmatic: the delegate isn't told, so no event goes back
    }

    func setVisible(_ visible: Bool) {
        self.visible = visible
        apply(animated: true)
    }

    func setNowPlaying(_ now: NowPlaying?) {
        guard now != nowPlaying else { return }
        nowPlaying = now
        if let now { miniPlayer.update(now) }
        apply(animated: true)
    }

    private func apply(animated wanted: Bool) {
        // The bar is hidden on sign-in, over the player and dialogs, and while typing: nothing to refresh by pulling there.
        (web as? StoryshelfViewController)?.pullable = visible
        let animated = wanted && view.window != nil && !UIAccessibility.isReduceMotionEnabled
        if isTabBarHidden == visible { setTabBarHidden(!visible, animated: animated) }
        let wantAccessory = visible && nowPlaying != nil
        if wantAccessory != accessoryShown {
            accessoryShown = wantAccessory
            setBottomAccessory(wantAccessory ? accessory : nil, animated: animated)
        }
    }

    // MARK: Taps, reported to the web code

    func tabBarController(_ tbc: UITabBarController, shouldSelectTab tab: UITab) -> Bool {
        if let i = tabs.firstIndex(of: tab) {
            GlassBarHub.emit?("tab", ["key": Self.keys[i], "again": tab === selectedTab])
        }
        return true
    }
}

/// Each tab's view controller. It borrows the one shared web view controller while it is on screen, so the page is never reloaded.
@available(iOS 26.0, *)
final class WebHostController: UIViewController {
    private let web: CAPBridgeViewController
    init(web: CAPBridgeViewController) {
        self.web = web
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError() }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        if web.parent !== self {
            web.willMove(toParent: nil)
            web.view.removeFromSuperview()
            web.removeFromParent()
            addChild(web)
            web.view.frame = view.bounds
            web.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            view.addSubview(web.view)
            web.didMove(toParent: self)
        }
        // The bar watches this scroll view to shrink and expand.
        if let scroll = web.webView?.scrollView { setContentScrollView(scroll, for: .bottom) }
    }
}

@available(iOS 26.0, *)
final class MiniPlayerView: UIView {
    private static let seconds: Set<Int> = [5, 10, 15, 30, 45, 60, 75, 90] // the numbers SF Symbols has a gobackward.N for
    private let tapArea = UIButton(type: .custom)
    private let cover = UIImageView()
    private let title = UILabel()
    private let subtitle = UILabel()
    private let back = UIButton(type: .system)
    private let play = UIButton(type: .system)
    private let spinner = UIActivityIndicatorView(style: .medium)
    private var coverUrl = ""
    private var coverTask: URLSessionDataTask?
    private var wasInline: Bool?
    private var changes = 0

    override init(frame: CGRect) {
        super.init(frame: frame)
        tapArea.addAction(UIAction { _ in GlassBarHub.emit?("open", [:]) }, for: .touchUpInside)
        back.addAction(UIAction { _ in GlassBarHub.emit?("skipBack", [:]) }, for: .touchUpInside)
        play.addAction(UIAction { _ in GlassBarHub.emit?("togglePlay", [:]) }, for: .touchUpInside)
        tapArea.accessibilityHint = "Opens the player"
        tapArea.translatesAutoresizingMaskIntoConstraints = false
        addSubview(tapArea)

        cover.backgroundColor = UIColor(red: 26 / 255, green: 30 / 255, blue: 36 / 255, alpha: 1) // raised-slate while loading
        cover.contentMode = .scaleAspectFill
        cover.clipsToBounds = true
        cover.layer.cornerRadius = 6
        // Scaled with Dynamic Type but capped: the bar's height is the system's and doesn't grow with the text.
        title.font = UIFontMetrics(forTextStyle: .subheadline).scaledFont(for: .systemFont(ofSize: 15, weight: .semibold), maximumPointSize: 19)
        subtitle.font = UIFontMetrics(forTextStyle: .caption1).scaledFont(for: .systemFont(ofSize: 12), maximumPointSize: 15)
        subtitle.textColor = .secondaryLabel
        for l in [title, subtitle] {
            l.adjustsFontForContentSizeCategory = true
            l.lineBreakMode = .byTruncatingTail
            l.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        }
        let labels = UIStackView(arrangedSubviews: [title, subtitle])
        labels.axis = .vertical
        labels.isUserInteractionEnabled = false
        let stack = PassThroughStack(arrangedSubviews: [cover, labels, back, play, spinner])
        stack.spacing = 8
        stack.alignment = .center
        stack.setCustomSpacing(12, after: cover)
        stack.translatesAutoresizingMaskIntoConstraints = false
        for b in [back, play] {
            b.setPreferredSymbolConfiguration(UIImage.SymbolConfiguration(pointSize: 20), forImageIn: .normal) // not scaled: the bar doesn't grow
            b.tintColor = .label // adapts to the glass over bright or dark content, as the title does
            b.accessibilityTraits = .button
            b.widthAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
            b.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        }
        spinner.widthAnchor.constraint(equalToConstant: 44).isActive = true
        spinner.color = .label
        spinner.accessibilityLabel = "Loading"
        addSubview(stack)
        NSLayoutConstraint.activate([
            tapArea.topAnchor.constraint(equalTo: topAnchor), tapArea.bottomAnchor.constraint(equalTo: bottomAnchor),
            tapArea.leadingAnchor.constraint(equalTo: leadingAnchor), tapArea.trailingAnchor.constraint(equalTo: trailingAnchor),
            cover.widthAnchor.constraint(equalToConstant: 36), cover.heightAnchor.constraint(equalToConstant: 36),
            stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 12),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -8),
            stack.centerYAnchor.constraint(equalTo: centerYAnchor),
            stack.heightAnchor.constraint(lessThanOrEqualTo: heightAnchor),
        ])
        registerForTraitChanges([UITraitTabAccessoryEnvironment.self]) { (v: MiniPlayerView, _) in v.layoutForEnvironment() }
        layoutForEnvironment()
    }

    required init?(coder: NSCoder) { fatalError() }

    // Inline (beside the shrunk tab button) is narrow: cover, title and play or pause only.
    private func layoutForEnvironment() {
        let inline = traitCollection.tabAccessoryEnvironment == .inline
        // This runs inside the system's shrink and grow animation, where a stack view animates a hidden control's
        // collapse (its 44pt minimum still holds), sliding skip back under play. So hide without animation, and bring
        // skip back in once the bar has room. The labels are clipped by the animating frame until they settle (a
        // title cut mid-word, with no ellipsis), so they fade in after it too.
        var fadeIn = false
        UIView.performWithoutAnimation {
            subtitle.isHidden = inline || subtitle.text?.isEmpty != false
            if inline != wasInline {
                let fades = [back, title, subtitle]
                fades.forEach { $0.layer.removeAllAnimations() } // a fade begun by a change that this one interrupts
                back.isHidden = inline
                fadeIn = wasInline != nil && !UIAccessibility.isReduceMotionEnabled
                fades.forEach { $0.alpha = fadeIn && !(inline && $0 !== title) ? 0 : 1 } // what is hidden stays at 1
                wasInline = inline
                changes += 1
            }
        }
        if fadeIn {
            let fades = inline ? [title] : [back, title, subtitle]
            let change = changes
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
                guard let self, change == self.changes else { return } // another change has begun
                self.title.setNeedsDisplay() // draw the text for the width it ended up with
                UIView.animate(withDuration: 0.2, delay: 0, options: .allowUserInteraction) { fades.forEach { $0.alpha = 1 } }
            }
        }
        // Only what is on show: a hidden control listed here would still be offered to VoiceOver.
        accessibilityElements = [tapArea] + [back, play, spinner].filter { !$0.isHidden }
    }

    func update(_ now: NowPlaying) {
        title.text = now.title
        subtitle.text = now.subtitle
        let n = Self.seconds.contains(now.skipBack) ? "gobackward.\(now.skipBack)" : "gobackward"
        back.setImage(UIImage(systemName: n), for: .normal)
        back.accessibilityLabel = "Skip back \(now.skipBack) seconds"
        play.setImage(UIImage(systemName: now.playing ? "pause.fill" : "play.fill"), for: .normal)
        play.accessibilityLabel = now.playing ? "Pause" : "Play"
        play.isHidden = now.busy
        spinner.isHidden = !now.busy
        if now.busy { spinner.startAnimating() } else { spinner.stopAnimating() }
        tapArea.accessibilityLabel = "Now playing: " + [now.title, now.subtitle].filter { !$0.isEmpty }.joined(separator: ", ")
        layoutForEnvironment()
        if now.coverUrl != coverUrl { loadCover(now.coverUrl) } // not on every progress update
    }

    private func loadCover(_ address: String) {
        coverUrl = address
        coverTask?.cancel()
        cover.image = nil
        guard let url = URL(string: address) else { return }
        coverTask = URLSession.shared.dataTask(with: url) { [weak self] data, _, _ in
            guard let data, let image = UIImage(data: data) else { return }
            DispatchQueue.main.async { if self?.coverUrl == address { self?.cover.image = image } }
        }
        coverTask?.resume()
    }
}

/// A stack that lets touches on its empty parts through to the "open the player" button behind it.
private final class PassThroughStack: UIStackView {
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit = super.hitTest(point, with: event)
        return hit === self ? nil : hit
    }
}
