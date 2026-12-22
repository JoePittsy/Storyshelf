import SwiftUI
import Capacitor

// App-local plugins are registered here: Capacitor only finds plugins from packages on its own.
final class StoryshelfViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(NativePlayerPlugin())
        bridge?.registerPluginInstance(GlassBarPlugin())
        // As a native app: swipe in from the left edge to go back (the web app's history, so the page under it slides
        // in, as UINavigationController's does), and no peek-and-pop preview on a long-pressed link.
        webView?.allowsBackForwardNavigationGestures = true
        webView?.allowsLinkPreview = false
        // Pull to refresh with iOS's own control. The page refetches what it shows (refresh/pullToRefresh.ts) and the
        // spinner stays until it says it's done.
        refresh.addTarget(self, action: #selector(pulledToRefresh(_:)), for: .valueChanged)
        refresh.tintColor = .secondaryLabel
        refresh.layer.zPosition = 1 // over the page, which starts at the very top of the screen
        webView?.scrollView.refreshControl = refresh
        // With the native bar, off until the web code shows it (GlassTabController).
        if !GlassBarSupport.available { pullable = true }
    }

    private let refresh = UIRefreshControl()

    /// Whether the page can be pulled past its top. Capacitor turns the web view's bounce off, and with it any refresh control.
    var pullable = false {
        didSet {
            webView?.scrollView.bounces = pullable
            webView?.scrollView.alwaysBounceVertical = pullable // a page shorter than the screen can be pulled too
        }
    }

    // The page runs under the status bar, so the spinner would sit behind the Dynamic Island: draw it below.
    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        refresh.bounds.origin.y = -view.safeAreaInsets.top
    }

    @objc private func pulledToRefresh(_ control: UIRefreshControl) {
        guard let webView else { return control.endRefreshing() }
        webView.callAsyncJavaScript(
            "if (window.storyshelfRefresh) await window.storyshelfRefresh();",
            arguments: [:], in: nil, in: .page
        ) { _ in control.endRefreshing() }
    }
}

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> UIViewController {
        let web = StoryshelfViewController()
        if #available(iOS 26, *), GlassBarSupport.available { return GlassTabController(web: web) }
        return web
    }

    public func updateUIViewController(_ vc: UIViewController, context: Context) {}
}
