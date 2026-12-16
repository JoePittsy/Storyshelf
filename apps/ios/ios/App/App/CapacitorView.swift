import SwiftUI
import Capacitor

// App-local plugins are registered here: Capacitor only finds plugins from packages on its own.
final class StoryshelfViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(NativePlayerPlugin())
    }
}

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> UIViewController {
        let web = StoryshelfViewController()
        if #available(iOS 26, *) { return GlassTabController(web: web) }
        return web
    }

    public func updateUIViewController(_ vc: UIViewController, context: Context) {}
}
