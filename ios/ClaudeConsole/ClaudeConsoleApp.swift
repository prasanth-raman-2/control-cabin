import SwiftUI

@main
struct ClaudeConsoleApp: App {
    @StateObject private var model = ConsoleModel()
    @Environment(\.scenePhase) private var scenePhase

    init() {
        Notifications.shared.bootstrap()
        UITableView.appearance().backgroundColor = .clear
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(model)
                .onOpenURL { url in model.handle(deepLink: url) }
                // A suspended app's socket dies without telling anyone, so coming
                // back to the foreground has to re-prove it and pull anything the
                // server recorded while we were away.
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active { model.appDidBecomeActive() }
                }
                .task {
                    // A tapped permission notification lands on that prompt, never
                    // on the chat list; its actions answer without opening the app.
                    Notifications.shared.route = { chatId in
                        model.tab = .chats
                        // resolve to a real session — assigning the id alone pushed
                        // an empty destination for any chat not already open
                        model.openByIdOrFetch(chatId)
                    }
                    Notifications.shared.answer = { chatId, requestId, allow in
                        // No live session needed — the socket only wants the two ids.
                        model.answer(chatId: chatId, requestId: requestId, allow: allow)
                    }
                    Notifications.shared.isForeground = { chatId in
                        UIApplication.shared.applicationState == .active && model.activeChatId == chatId
                    }
                    if DemoData.isActive {
                        DemoData.seed(model)
                    } else if model.phase == .unlock {
                        await model.unlock()
                    }
                }
        }
    }
}
