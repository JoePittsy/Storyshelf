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
        let refresh = UIRefreshControl()
        refresh.addTarget(self, action: #selector(pulledToRefresh(_:)), for: .valueChanged)
        webView?.scrollView.refreshControl = refresh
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
