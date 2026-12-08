// TeleAgent助手 原生窗口壳（2026-12-08 客户端化）
// ---------------------------------------------------------------
// 职责：给桥客户端一个真正的 macOS 窗口——NSWindow + WKWebView 承载桥内置
// 状态面板（http://127.0.0.1:47331/）。壳只做「窗口」这一件事：
//   · 面板内容/样式迭代全在 bridge.js 的 HTML 模板里，改界面无需重编译壳；
//   · 守护（任务轮询/执行）归 launchd 管，与壳进程完全解耦——关壳/退壳不影
//     响 AI 操控能力，双击或从 Dock 重开即恢复观察窗；
//   · 关窗不退出（驻留 Dock，点 Dock 重开窗）；Cmd+Q 退出壳同样不影响守护。
// 守护未就绪时自动重试加载（安装后首次打开/守护启动竞态场景），指数退避至多 12 次。
import Cocoa
import WebKit

let panelPort = ProcessInfo.processInfo.environment["AGENT_PANEL_PORT"] ?? "47331"
let panelURL = URL(string: "http://127.0.0.1:\(panelPort)/")!

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate {
    var window: NSWindow!
    var webView: WKWebView!
    private var retryCount = 0
    private var retryTimer: Timer?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let rect = NSRect(x: 0, y: 0, width: 660, height: 500)
        window = NSWindow(contentRect: rect,
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = "TeleAgent 助手"
        window.contentMinSize = NSSize(width: 480, height: 380)
        // 跨桌面拉显示：用户在别的 Space/全屏 app 时打开客户端，窗口自动到当前活跃桌面
        // （否则窗口留在主 Space，用户「打开了却看不见」——CGWindowList onscreen=1 但用户视角无窗）
        window.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
        window.center()
        window.delegate = self

        let config = WKWebViewConfiguration()
        // 面板是自家内容且纯只读；仍禁其打开外部 target=_blank 之外的意外跳转（新窗口走系统浏览器）
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        webView = WKWebView(frame: rect, configuration: config)
        webView.navigationDelegate = self
        window.contentView = webView

        loadPanel()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    private func loadPanel() {
        webView.load(URLRequest(url: panelURL))
    }

    // 守护可能刚被 launchd 拉起（面板端口未监听）——加载失败指数退避重试：
    // 0.8s 起步 ×1.5 递增，12 次后放弃并白屏（用户重开壳可再来）。
    private func scheduleRetry() {
        retryCount += 1
        guard retryCount <= 12 else { return }
        let delay = 0.8 * pow(1.5, Double(retryCount - 1))
        retryTimer?.invalidate()
        retryTimer = Timer.scheduledTimer(withTimeInterval: delay, repeats: false) { [weak self] _ in
            self?.loadPanel()
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        scheduleRetry()
    }
    // 连接被拒的失败有时以 commit 失败形式上报——同样兜底重试
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        scheduleRetry()
    }

    // 点 Dock 图标：无可见窗口时重新展开（关窗驻留场景）
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag { window.makeKeyAndOrderFront(self) }
        return true
    }

    // 关窗不退出壳（守护在 launchd；壳驻留便于随时点开）——退出走 Cmd+Q / Dock 右键
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return false
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
