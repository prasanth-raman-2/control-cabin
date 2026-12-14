import Foundation
import UserNotifications

/// Three classes, and they are not equal (§9):
///
///  1 blocking  — a permission request. The agent is idle until answered, so this
///                interrupts, is time-sensitive, and carries actions.
///  2 progress  — turn finished, turn stalled. Interruptive only if asked for.
///  3 ambient   — chat errored, service down. Passive.
///
/// "Allow once" and "Deny" are answerable from the notification. "Allow always"
/// deliberately is not: persisting a rule to disk should require the full context.
@MainActor
final class Notifications: NSObject, ObservableObject {
    static let shared = Notifications()

    static let permissionCategory = "cc.permission"
    static let allowOnceAction = "cc.allowOnce"
    static let denyAction = "cc.deny"

    @Published var enabled: [NotificationClass: Bool] = Notifications.loadEnabled() {
        didSet { Notifications.saveEnabled(enabled) }
    }

    /// The toggles are a preference, not a session detail — they have to survive
    /// a relaunch or the settings screen is lying.
    private static let storeKey = "cc.notifications"

    private static func loadEnabled() -> [NotificationClass: Bool] {
        let defaults: [NotificationClass: Bool] = [
            .permission: true, .turnFinished: true, .stalled: true,
            .chatErrored: false, .serviceDown: false,
        ]
        guard let stored = UserDefaults.standard.dictionary(forKey: storeKey) as? [String: Bool] else { return defaults }
        var merged = defaults
        for (key, value) in stored {
            if let item = NotificationClass(rawValue: key) { merged[item] = value }
        }
        return merged
    }

    private static func saveEnabled(_ value: [NotificationClass: Bool]) {
        UserDefaults.standard.set(Dictionary(uniqueKeysWithValues: value.map { ($0.key.rawValue, $0.value) }), forKey: storeKey)
    }

    /// Set by the app: true while the user is looking at this exact chat, so a
    /// "turn finished" banner does not interrupt the thing it is announcing.
    var isForeground: (String) -> Bool = { _ in false }
    @Published var authorized = false

    /// Set by the app so a tapped notification can land on the right prompt.
    var route: ((String) -> Void)?
    var answer: ((String, String, Bool) -> Void)?

    private let center = UNUserNotificationCenter.current()

    func bootstrap() {
        center.delegate = self
        let allowOnce = UNNotificationAction(identifier: Self.allowOnceAction, title: "Allow once", options: [.authenticationRequired])
        let deny = UNNotificationAction(identifier: Self.denyAction, title: "Deny", options: [.destructive])
        let category = UNNotificationCategory(identifier: Self.permissionCategory,
                                              actions: [allowOnce, deny],
                                              intentIdentifiers: [],
                                              options: [.customDismissAction])
        center.setNotificationCategories([category])
        center.getNotificationSettings { [weak self] settings in
            Task { @MainActor in self?.authorized = settings.authorizationStatus == .authorized }
        }
    }

    func requestAuthorization() async {
        // .timeSensitive as an *option* needs the time-sensitive entitlement; the
        // interruption level set per-notification is what actually matters here.
        let granted = (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) ?? false
        authorized = granted
    }

    /// Asked for once, when the app first has a server to watch. Waiting for the
    /// user to find Settings → Notifications meant most people never got any.
    /// Re-read what iOS currently thinks, so the settings screen cannot go stale
    /// after someone changes it in the system settings app.
    func refreshAuthorization() async {
        let settings = await center.notificationSettings()
        authorized = [.authorized, .provisional, .ephemeral].contains(settings.authorizationStatus)
    }

    func requestAuthorizationIfNeeded() async {
        let settings = await center.notificationSettings()
        switch settings.authorizationStatus {
        case .notDetermined: await requestAuthorization()
        case .authorized, .provisional, .ephemeral: authorized = true
        default: authorized = false
        }
    }

    /// Posted straight from the socket payload — the earlier version only fired
    /// when the chat happened to be open in memory, which is exactly the case
    /// where you do not need telling.
    func permissionArrived(chat: String, chatId: String, request: PermissionRequest) {
        guard enabled[.permission] == true else { return }
        let content = UNMutableNotificationContent()
        content.title = "Permission needed — the agent is waiting"
        content.subtitle = request.command
        content.body = "\(chat) · \(request.toolName)\(request.detail.map { " · \($0)" } ?? "")"
        content.categoryIdentifier = Self.permissionCategory
        content.userInfo = ["chatId": chatId, "requestId": request.requestId]
        content.interruptionLevel = .timeSensitive
        content.sound = .default
        post(content, id: request.requestId)
    }

    func turnFinished(chat: String, chatId: String, cost: Double) {
        guard enabled[.turnFinished] == true else { return }
        // Announcing a turn you are watching finish is noise.
        guard !isForeground(chatId) else { return }
        let content = UNMutableNotificationContent()
        content.title = "Turn finished"
        content.body = String(format: "%@ · $%.4f", chat, cost)
        content.userInfo = ["chatId": chatId]
        content.interruptionLevel = .passive
        post(content, id: "finish-\(chatId)-\(Int(Date().timeIntervalSince1970))")
    }

    func stalled(chat: String, chatId: String) {
        guard enabled[.stalled] == true else { return }
        let content = UNMutableNotificationContent()
        content.title = "No output for 3 minutes"
        content.body = "\(chat) · usually a usage limit. Nothing has failed."
        content.userInfo = ["chatId": chatId]
        content.interruptionLevel = .active
        post(content, id: "stall-\(chatId)")
    }

    func serviceDown(_ name: String) {
        guard enabled[.serviceDown] == true else { return }
        let content = UNMutableNotificationContent()
        content.title = "\(name) stopped"
        content.body = "Delivered quietly. No sound, no badge."
        content.interruptionLevel = .passive
        post(content, id: "svc-\(name)")
    }

    private func post(_ content: UNMutableNotificationContent, id: String) {
        center.add(UNNotificationRequest(identifier: id, content: content, trigger: nil))
    }
}

extension Notifications: UNUserNotificationCenterDelegate {
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .sound]
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            didReceive response: UNNotificationResponse) async {
        let info = response.notification.request.content.userInfo
        let chatId = info["chatId"] as? String
        let requestId = info["requestId"] as? String
        await MainActor.run {
            switch response.actionIdentifier {
            case Self.allowOnceAction:
                if let chatId, let requestId { self.answer?(chatId, requestId, true) }
            case Self.denyAction:
                if let chatId, let requestId { self.answer?(chatId, requestId, false) }
            default:
                // Tapping lands on the prompt itself, never on the chat list.
                if let chatId { self.route?(chatId) }
            }
        }
    }
}
