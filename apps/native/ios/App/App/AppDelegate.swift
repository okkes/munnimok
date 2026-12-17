import UIKit
import Capacitor
import AuthenticationServices
import FirebaseCore
import FirebaseMessaging

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Firebase only with a real config (the committed placeholder has an empty GOOGLE_APP_ID); without it push is raw APNs
        if let path = Bundle.main.path(forResource: "GoogleService-Info", ofType: "plist"),
           let options = FirebaseOptions(contentsOfFile: path), !options.googleAppID.isEmpty {
            FirebaseApp.configure(options: options)
        }
        return true
    }

    // without these two forwards the Capacitor push plugin never fires 'registration'/'registrationError' on iOS
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        guard FirebaseApp.app() != nil else {
            NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
            return
        }
        Messaging.messaging().apnsToken = deviceToken
        Messaging.messaging().token { token, error in
            if let token {
                NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: token)
            } else {
                NotificationCenter.default.post(
                    name: .capacitorDidFailToRegisterForRemoteNotifications,
                    object: error ?? NSError(domain: "app.munni.push", code: -1)
                )
            }
        }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }
}

// MARK: - the platform auth session (docs/native-auth-popupless.md)
//
// ASWebAuthenticationSession hands the callback scheme straight to JS: no "Open in munni?" question at the end,
// at the price of one consent alert at the start. prefersEphemeralWebBrowserSession stays false so the Logto cookie survives.
@objc(AuthSessionPlugin)
public class AuthSessionPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AuthSessionPlugin"
    public let jsName = "AuthSession"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise)
    ]
    private var session: ASWebAuthenticationSession?
    private var presenter: AuthSessionPresenter?

    @objc func start(_ call: CAPPluginCall) {
        guard let urlString = call.getString("url"), let url = URL(string: urlString) else {
            call.reject("url is required")
            return
        }
        let scheme = call.getString("callbackScheme")
        DispatchQueue.main.async {
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme) { callbackURL, error in
                self.session = nil
                if let error = error {
                    let nsError = error as NSError
                    if nsError.domain == ASWebAuthenticationSessionErrorDomain,
                       nsError.code == ASWebAuthenticationSessionError.canceledLogin.rawValue {
                        call.resolve(["url": NSNull(), "cancelled": true])
                        return
                    }
                    call.reject(error.localizedDescription)
                    return
                }
                call.resolve(["url": callbackURL?.absoluteString ?? NSNull()])
            }
            session.prefersEphemeralWebBrowserSession = false
            let presenter = AuthSessionPresenter(window: self.bridge?.viewController?.view.window)
            self.presenter = presenter
            session.presentationContextProvider = presenter
            self.session = session
            if !session.start() {
                self.session = nil
                call.reject("the auth session could not start")
            }
        }
    }

    // a bank app hands its https return to Safari, not to this sheet: the consent finishes there and the sheet
    // would sit on "returning…" for ever; cancelling resolves the pending start as cancelled
    @objc func cancel(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.session?.cancel()
            self.session = nil
            call.resolve()
        }
    }
}

private class AuthSessionPresenter: NSObject, ASWebAuthenticationPresentationContextProviding {
    private let window: UIWindow?
    init(window: UIWindow?) { self.window = window }
    // the view's window is nil for a moment after the app comes back, and an unattached anchor makes the session
    // refuse to start (error 3): prefer the key window of the moment, then the captured one
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        let key = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap { $0.windows }
            .first { $0.isKeyWindow }
        return key ?? window ?? ASPresentationAnchor()
    }
}

// Main.storyboard names this controller: that is how the in-app plugins get registered on the bridge
class MunniViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(AuthSessionPlugin())
        bridge?.registerPluginInstance(StoreGuardPlugin())
    }
}
