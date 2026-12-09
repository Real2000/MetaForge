// MetaForge 桌面客户端壳 v1.0.7（2026-12-09 客户端融合）
// ---------------------------------------------------------------
// v1.0.7 融合架构：主窗口 = 完整平台页面（对话/工作台/我的设备，登录态持久），
// 桥接状态面板降级为副窗口（菜单「窗口 → 桥接状态面板」，懒创建）。
//   · 主窗/副窗共用 WebWindow（NSWindow + WKWebView + 指数退避重试）；
//   · 守护（任务轮询/执行）归 launchd 管，与本壳完全解耦——关壳/退壳不影响
//     AI 操控能力；壳崩溃或被删，守护照常运行；
//   · 外链（target=_blank / 新窗口请求）一律拒绝 webview，改走系统浏览器——
//     壳内只承载自家内容；
//   · 平台地址：AP_PLATFORM_URL 覆盖（私有化部署友好），默认生产域名。
// 守护未就绪时副窗自动重试加载（安装后首次打开竞态场景）；主窗断网同样重试。
import Cocoa
import WebKit

let platformURL = URL(string: ProcessInfo.processInfo.environment["AP_PLATFORM_URL"] ?? "https://metaforge.club")!
let panelPort = ProcessInfo.processInfo.environment["AGENT_PANEL_PORT"] ?? "47331"
let panelURL = URL(string: "http://127.0.0.1:\(panelPort)/")!

/// 通用 WebView 窗口：加载一个 URL，失败指数退避重试，标题跟随页面
final class WebWindow: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    var window: NSWindow! // IUO：super.init 后才创建（Swift 两阶段初始化，delegate 不能在 init 前绑 self）
    var webView: WKWebView!
    private let url: URL
    private let fixedTitle: String? // 副窗固定标题；主窗传 nil = 跟随页面 title
    private var retryCount = 0
    private var retryTimer: Timer?

    init(url: URL, title: String?, size: NSSize, minSize: NSSize) {
        self.url = url
        self.fixedTitle = title
        super.init()
        let rect = NSRect(x: 0, y: 0, width: size.width, height: size.height)
        window = NSWindow(contentRect: rect,
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = title ?? "MetaForge"
        window.contentMinSize = minSize
        // 跨桌面拉显示：用户在别的 Space/全屏 app 时打开客户端，窗口自动到当前活跃桌面
        // （否则窗口留在主 Space，用户「打开了却看不见」——实测教训）
        window.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
        window.delegate = self
        let config = WKWebViewConfiguration()
        // 登录态持久：default dataStore 即持久存储（cookie + localStorage），
        // 用户登录一次，之后打开免登录；不显式设 nonPersistent。
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        webView = WKWebView(frame: rect, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        window.contentView = webView
        window.center()
        load()
    }

    func load() { webView.load(URLRequest(url: url)) }

    /// 加载失败指数退避：0.8s 起步 ×1.5 递增，12 次后放弃（用户重开窗口可再来）
    private func scheduleRetry() {
        retryCount += 1
        guard retryCount <= 12 else { return }
        let delay = 0.8 * pow(1.5, Double(retryCount - 1))
        retryTimer?.invalidate()
        retryTimer = Timer.scheduledTimer(withTimeInterval: delay, repeats: false) { [weak self] _ in
            self?.load()
        }
    }

    // 主窗标题跟随平台页面 title；失败/提交失败统一重试
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if fixedTitle == nil, let t = webView.title, !t.isEmpty { window.title = t }
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { scheduleRetry() }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { scheduleRetry() }

    // 外链/新窗口请求：拒绝在壳内开新 webview，交系统浏览器——壳内只承载自家内容
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let u = navigationAction.request.url, u.scheme == "http" || u.scheme == "https" {
            NSWorkspace.shared.open(u)
        }
        return nil
    }

    func show() { window.makeKeyAndOrderFront(nil) }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    var mainWindow: WebWindow!
    var panelWindow: WebWindow?

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildMainMenu()
        mainWindow = WebWindow(url: platformURL, title: nil,
                               size: NSSize(width: 1280, height: 860),
                               minSize: NSSize(width: 960, height: 640))
        mainWindow.show()
        NSApp.activate(ignoringOtherApps: true)
    }

    /// 副窗（桥接状态面板）：懒创建，关窗不销毁配置，重开秒载
    @objc func togglePanel() {
        if let p = panelWindow { p.show(); return }
        let p = WebWindow(url: panelURL, title: "MetaForge · 桥接状态",
                          size: NSSize(width: 720, height: 560),
                          minSize: NSSize(width: 480, height: 380))
        panelWindow = p
        p.show()
    }

    /// 原生菜单：MetaForge 应用菜单 + 窗口菜单（桥接状态面板入口）
    private func buildMainMenu() {
        let main = NSMenu()
        let appMenu = NSMenuItem()
        let appSub = NSMenu()
        appSub.addItem(withTitle: "关于 MetaForge", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appSub.addItem(.separator())
        appSub.addItem(withTitle: "退出（守护继续后台运行）", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenu.submenu = appSub
        main.addItem(appMenu)
        let winMenu = NSMenuItem()
        let winSub = NSMenu(title: "窗口")
        winSub.addItem(withTitle: "桥接状态面板", action: #selector(togglePanel), keyEquivalent: "b")
        winSub.addItem(.separator())
        winSub.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        winMenu.submenu = winSub
        main.addItem(winMenu)
        NSApp.mainMenu = main
    }

    // 点 Dock 图标：无可见窗口时重展主窗（关窗驻留场景）
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag { mainWindow.show() }
        return true
    }

    // 关窗不退出壳（守护在 launchd）——退出走 Cmd+Q / Dock 右键
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return false
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
