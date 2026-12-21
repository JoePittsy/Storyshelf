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
