import UIKit
import WebKit
import Capacitor

// SPIKE (iOS 26+): Apple Music style bottom bar over the one shared web view.
// One StoryshelfViewController is re-parented into whichever tab is selected, so the
// page is never reloaded; its scroll view is handed to each tab as the bottom content
// scroll view so the tab bar can minimise (and the accessory go inline) as it scrolls.

@available(iOS 26.0, *)
final class GlassTabController: UITabBarController, WKScriptMessageHandler {
    let web: CAPBridgeViewController
    private let miniPlayer = MiniPlayerView()
    private lazy var accessory = UITabAccessory(contentView: miniPlayer)
    private let names = ["library", "series", "history", "settings", "search"]

    init(web: CAPBridgeViewController) {
        self.web = web
        super.init(nibName: nil, bundle: nil)
        func tab(_ i: Int, _ title: String, _ symbol: String) -> UITab {
            UITab(title: title, image: UIImage(systemName: symbol), identifier: names[i]) { [unowned self] _ in
                WebHostController(web: self.web)
            }
        }
        let search = UISearchTab { [unowned self] _ in WebHostController(web: self.web) }
        tabs = [tab(0, "Library", "books.vertical"), tab(1, "Series", "rectangle.stack"),
                tab(2, "History", "clock"), tab(3, "Settings", "gearshape"), search]
        tabBarMinimizeBehavior = .onScrollDown
        bottomAccessory = accessory
        delegate = self
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        // Web -> native: webkit.messageHandlers.glassBar.postMessage("hide" | "show")
        web.loadViewIfNeeded()
        web.webView?.configuration.userContentController.add(WeakHandler(self), name: "glassBar")
    }

    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        setChromeHidden((m.body as? String) == "hide")
    }

    /// For the full-screen Now Playing page.
    func setChromeHidden(_ hidden: Bool) {
        setTabBarHidden(hidden, animated: true)
        setBottomAccessory(hidden ? nil : accessory, animated: true)
    }
}

@available(iOS 26.0, *)
extension GlassTabController: UITabBarControllerDelegate {
    // Native -> web: the page listens for "nativeTab".
    func tabBarController(_ tbc: UITabBarController, didSelectTab selectedTab: UITab, previousTab: UITab?) {
        web.webView?.evaluateJavaScript(
            "window.dispatchEvent(new CustomEvent('nativeTab',{detail:'\(selectedTab.identifier)'}))")
    }
}

private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ t: WKScriptMessageHandler) { target = t }
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        target?.userContentController(c, didReceive: m)
    }
}

/// Each tab's view controller. It borrows the shared web view controller while it is on screen.
final class WebHostController: UIViewController {
    let web: CAPBridgeViewController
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
        if #available(iOS 26.0, *), let scroll = web.webView?.scrollView {
            setContentScrollView(scroll, for: .bottom)
        }
    }
}

@available(iOS 26.0, *)
final class MiniPlayerView: UIView {
    private let art = UIView()
    private let title = UILabel()
    private let back = UIButton(type: .system)
    private let play = UIButton(type: .system)

    override init(frame: CGRect) {
        super.init(frame: frame)
        art.backgroundColor = .systemOrange
        art.layer.cornerRadius = 6
        title.text = "Now playing: Chapter 3"
        title.font = .preferredFont(forTextStyle: .subheadline)
        back.setImage(UIImage(systemName: "gobackward.15"), for: .normal)
        play.setImage(UIImage(systemName: "play.fill"), for: .normal)
        let stack = UIStackView(arrangedSubviews: [art, title, UIView(), back, play])
        stack.spacing = 12
        stack.alignment = .center
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            art.widthAnchor.constraint(equalToConstant: 32), art.heightAnchor.constraint(equalToConstant: 32),
            stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 12),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -12),
            stack.topAnchor.constraint(equalTo: topAnchor, constant: 4),
            stack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -4),
        ])
        registerForTraitChanges([UITraitTabAccessoryEnvironment.self]) { (v: MiniPlayerView, _) in v.adapt() }
        adapt()
    }
    required init?(coder: NSCoder) { fatalError() }

    // Inline (beside the collapsed tab button) is narrow: keep artwork and play only.
    private func adapt() {
        let inline = traitCollection.tabAccessoryEnvironment == .inline
        title.isHidden = inline
        back.isHidden = inline
    }
}
