import UIKit
import Capacitor

// iOS 27 ends an app built with its SDK at the start when no scene is declared (Apple TN3187): Info.plist names this class,
// and Main.storyboard gives it the window
class SceneDelegate: UIResponder, UIWindowSceneDelegate {

    var window: UIWindow?

    // a start by a link or a quick action tells of it here alone, before the page listens
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
        if let shortcut = connectionOptions.shortcutItem {
            follow(shortcut)
        }
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }

    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem, completionHandler: @escaping (Bool) -> Void) {
        completionHandler(follow(shortcutItem))
    }

    // quick actions reuse the munni:// deep-link path (deepLinkToPath accepts it in both channels); the stamp lets the page
    // follow one it missed from the launch url (the event dies with a reclaimed web process), and only once
    @discardableResult
    private func follow(_ shortcut: UIApplicationShortcutItem) -> Bool {
        let stamp = Int64(Date().timeIntervalSince1970 * 1000)
        guard let url = URL(string: "munni://\(shortcut.type)?at=\(stamp)") else { return false }
        return ApplicationDelegateProxy.shared.application(UIApplication.shared, open: url, options: [:])
    }
}
