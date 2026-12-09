#!/bin/bash
# P5.27b 构建 Mac 安装包（DMG 标准分发 + zip 备用）
# 产物：
#   public/downloads/MetaForge.dmg   —— 双击挂载 → 拖 .app 到 Applications 完成安装
#   public/downloads/MetaForge.zip   —— 解压即用（备用格式）
#
# DMG 内容布局（Finder 拖拽安装体验）：
#   [MetaForge.app] [Applications⇒] [使用说明.txt] [卸载.command]
#   .background/background.png —— 安装窗口背景（隐藏目录）
set -euo pipefail
cd "$(dirname "$0")/.."

APP_NAME="MetaForge"
BUNDLE_ID="com.teleagent.bridge"
# 版本单一事实源：从 bridge.js 的 BRIDGE_VERSION 提取（2026-12-07：硬编码曾致 DMG 版本
# 与桥代码脱节——桥 1.0.3 出厂包仍标 1.0.2）。改版本只改 bridge.js 一处。
APP_VERSION="$(grep -m1 -o "BRIDGE_VERSION = '[0-9][0-9.]*'" local-bridge/bridge.js | cut -d"'" -f2)"
[ -n "$APP_VERSION" ] || { echo "!! 提取 BRIDGE_VERSION 失败（bridge.js 缺常量）"; exit 1; }
OUT_DIR="public/downloads"
WORK="$(mktemp -d)"
STAGE="$WORK/${APP_NAME}.app"
DMG_STAGING="$WORK/dmg"
DMG_RAW="$WORK/raw.dmg"
DMG_OUT="$OUT_DIR/${APP_NAME}.dmg"
BG_SRC="$(dirname "$0")/assets/dmg-background.jpg"
NODE_BIN="$(command -v node)"
VOL_NAME="MetaForge 智能体平台"

echo "==> 使用 Node 运行时：$NODE_BIN ($(node -p 'process.arch'))"
mkdir -p "$STAGE/Contents/MacOS" "$STAGE/Contents/Resources" "$OUT_DIR"

# ① Node 二进制（自包含，用户无需装 Node）
cp "$NODE_BIN" "$STAGE/Contents/MacOS/node"
chmod +x "$STAGE/Contents/MacOS/node"

# ② bridge.js
cp local-bridge/bridge.js "$STAGE/Contents/MacOS/bridge.js"

# ②½ Swift 原生窗口壳（v1.0.7 客户端融合）：主窗=完整平台 + 副窗=桥接状态面板。
# 有 Xcode CLT 则编译——真窗口；无则跳过（launcher 回退浏览器面板模式，功能不残缺）。
# 面板/平台内容均在运行时加载——改界面无需重编译壳。
if xcrun swiftc --version >/dev/null 2>&1; then
  echo "==> 编译原生窗口壳（panel-shell）"
  xcrun swiftc -O -o "$STAGE/Contents/MacOS/panel-shell" local-bridge/shell.swift \
    || echo "!! 壳编译失败，安装包将回退浏览器面板模式"
else
  echo "!! 无 Xcode CLT，跳过壳编译（浏览器面板模式）"
fi

# ③ 引导主程序（v1.0.5 新架构：守护与本 app 解耦）
#    守护本体安装到 ~/Library/Application Support/TeleAgentBridge/runtime/（node + bridge.js），
#    launchd 指向 runtime——本 app 只是「客户端壳」：被删/移动不影响守护，任何位置打开都会自愈安装。
cat > "$STAGE/Contents/MacOS/${APP_NAME}" << 'LAUNCHER'
#!/bin/bash
# MetaForge 客户端主引导（v1.0.7：App 改名，主窗=完整平台）
# 双击/点 Dock：自愈式安装守护（runtime 解耦）→ 配对引导（首次）→ 打开原生窗口
DIR="$(cd "$(dirname "$0")" && pwd)"
RT="$HOME/Library/Application Support/TeleAgentBridge/runtime"
CONF_DIR="$HOME/Library/Application Support/TeleAgentBridge"
PLIST="$HOME/Library/LaunchAgents/com.teleagent.bridge.plist"
LOG="$HOME/Library/Logs/teleagent-bridge.log"

# 平台地址（默认公网域名；私有化部署可用 AP_PLATFORM_URL 覆盖）
PLATFORM_URL="${AP_PLATFORM_URL:-https://metaforge.club}"

notify() { osascript -e "display notification \"$1\" with title \"MetaForge 客户端\"" 2>/dev/null || true; }

# ---------- App Translocation 防呆（2026-12-07 v1.0.2）：从 DMG 直接双击运行时，macOS
# Gatekeeper 会把 app 挂到随机只读临时路径——检测到即把 .app 完整复制到 /Applications
# 完成正规安装，引导用户从「应用程序」重新打开。 ----------
case "$DIR" in
  */AppTranslocation/*)
    APP_ROOT="$(cd "$DIR/../.." && pwd)"
    DEST="/Applications/$(basename "$APP_ROOT")"
    rm -rf "$DEST" 2>/dev/null || true
    if cp -R "$APP_ROOT" "$DEST" 2>/dev/null; then
      xattr -dr com.apple.quarantine "$DEST" 2>/dev/null || true
      osascript -e "display dialog \"检测到你是从安装镜像里直接运行的 📦

已自动复制到「应用程序」文件夹完成安装。
请从「启动台 / 应用程序」重新打开一次 MetaForge。

（首次打开若仍提示\"无法验证开发者\"：右键 App → 打开，仅需一次）

当前镜像窗口里的程序可以退出了。\" buttons {\"好，去应用程序\"} default button 1 with icon note" 2>/dev/null || true
      open -R "$DEST" 2>/dev/null || open /Applications 2>/dev/null || true
      exit 0
    fi
    ;;
esac

# ---------- ① 守护自愈安装：runtime 缺文件则从本 app 内补齐（app 移动/重装后依然可自愈） ----------
mkdir -p "$RT"
for f in node bridge.js; do
  if [ ! -s "$RT/$f" ]; then
    cp "$DIR/$f" "$RT/$f" 2>/dev/null && chmod +x "$RT/node" 2>/dev/null
  fi
done
if [ ! -x "$RT/node" ] || [ ! -f "$RT/bridge.js" ]; then
  osascript -e 'display dialog "守护安装失败：请重新下载安装包" with title "MetaForge 客户端" buttons {"好"} default button 1 with icon stop' 2>/dev/null
  exit 1
fi
NODE="$RT/node"; BRIDGE="$RT/bridge.js"

# ---------- ② 写入桥配置（无条件：--pair/--status 等手动调用读的是 config.json） ----------
"$NODE" -e "
  const fs=require('fs'),os=require('os'),path=require('path');
  const f=path.join(os.homedir(),'Library','Application Support','TeleAgentBridge','config.json');
  let c={};try{c=JSON.parse(fs.readFileSync(f))}catch{}
  c.platform_url='$PLATFORM_URL';
  fs.mkdirSync(path.dirname(f),{recursive:true});
  fs.writeFileSync(f,JSON.stringify(c,null,2));
" 2>/dev/null || true

# ---------- ③ launchd 注册：仅当 plist 未指向 runtime 时重写+重载（避免每次开窗重启守护） ----------
NEED_REG=0
if [ ! -f "$PLIST" ] || ! grep -q "$RT/node" "$PLIST" 2>/dev/null; then
  NEED_REG=1
  mkdir -p "$HOME/Library/LaunchAgents"
  cat > "$PLIST" << PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.teleagent.bridge</string>
  <key>ProgramArguments</key>
  <array>
    <string>$RT/node</string>
    <string>$RT/bridge.js</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>AP_PLATFORM_URL</key><string>$PLATFORM_URL</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
PL
fi
if [ "$NEED_REG" = "1" ]; then
  launchctl unload "$PLIST" 2>/dev/null || true
  launchctl load "$PLIST" 2>/dev/null || true
fi

# ---------- ④ 配对引导（首次） ----------
sleep 1
STATUS="$("$NODE" "$BRIDGE" --status 2>/dev/null | head -c 400 || echo '{}')"
if echo "$STATUS" | grep -q '"paired": *true'; then
  notify "已配对并运行中 ✅"
else
  CODE="$(osascript -e 'display dialog "首次使用请输入网页端「我的设备」页生成的 6 位配对码：

（网页：智能体平台 → 左侧导航「我的设备」→ 生成配对码）" default answer "" with title "MetaForge 客户端配对" buttons {"取消", "配对"} default button 2' -e 'text returned of result' 2>/dev/null || true)"
  if [[ -n "$CODE" ]] && [[ "$CODE" =~ ^[0-9]{6}$ ]]; then
    RESULT="$("$NODE" "$BRIDGE" --pair "$CODE" 2>&1 | head -1)"
    notify "$RESULT"
    launchctl unload "$PLIST" 2>/dev/null || true
    launchctl load "$PLIST" 2>/dev/null || true
    osascript -e "display dialog \"$RESULT

配对完成后，可在对话里对 AI 说：
「帮我在桌面建个文件夹」试试看 😊\" buttons {\"好\"} default button 1 with icon note" 2>/dev/null || true
  else
    notify "未完成配对。守护已后台运行，可稍后在网页生成配对码后重新打开本应用配对。"
  fi
fi

# ---------- ⑤ 打开客户端窗口：原生壳优先（主窗=完整平台，副窗=桥接状态）；无壳回退浏览器 ----------
# 壳关窗不退出（驻留 Dock），Cmd+Q 退壳不影响守护与 AI 操控
if [[ -x "$DIR/panel-shell" ]]; then
  AP_PLATFORM_URL="$PLATFORM_URL" exec "$DIR/panel-shell"
else
  open "http://127.0.0.1:47331/"
  exit 0
fi
LAUNCHER
chmod +x "$STAGE/Contents/MacOS/${APP_NAME}"

# ④ 卸载脚本（DMG 根目录也放一份，双击即卸）
cat > "$STAGE/Contents/MacOS/uninstall.command" << 'UNINSTALL'
#!/bin/bash
PLIST="$HOME/Library/LaunchAgents/com.teleagent.bridge.plist"
launchctl unload "$PLIST" 2>/dev/null || true
rm -f "$PLIST"
echo "已停止守护并移除开机自启。"
echo "如需彻底清理，可再删除 ~/Library/Application Support/TeleAgentBridge（配置/备份/运行时）。"
read -r -p "按回车关闭…" _
UNINSTALL
chmod +x "$STAGE/Contents/MacOS/uninstall.command"

# ⑤ Info.plist（2026-12-08 客户端化：去 LSUIElement——标准 GUI 应用，Dock 图标常驻、可点开主窗口）
cat > "$STAGE/Contents/Info.plist" << PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>${APP_NAME}</string>
  <key>CFBundleIdentifier</key><string>${BUNDLE_ID}</string>
  <key>CFBundleName</key><string>${APP_NAME}</string>
  <key>CFBundleDisplayName</key><string>MetaForge 智能体平台客户端</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${APP_VERSION}</string>
  <key>CFBundleVersion</key><string>$(echo "$APP_VERSION" | tr -d '.')</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>NSAppleEventsUsageDescription</key><string>用于配对引导的系统对话框与通知</string>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key><true/>
  </dict>
</dict>
</plist>
PLIST

# ⑥ 图标（icon-512 → icns）
ICONSET="$(mktemp -d)/icon.iconset"
mkdir -p "$ICONSET"
if [[ -f public/icons/icon-512.png ]]; then
  for sz in 16 32 64 128 256 512; do
    sips -z $sz $sz public/icons/icon-512.png --out "$ICONSET/icon_${sz}x${sz}.png" >/dev/null 2>&1
    sips -z $((sz*2)) $((sz*2)) public/icons/icon-512.png --out "$ICONSET/icon_${sz}x${sz}@2x.png" >/dev/null 2>&1
  done
  iconutil -c icns "$ICONSET" -o "$STAGE/Contents/Resources/AppIcon.icns" >/dev/null 2>&1 && \
    plutil -replace CFBundleIconFile -string "AppIcon" "$STAGE/Contents/Info.plist" || true
fi

# ⑦½ ad-hoc 签名（v1.0.7）：本机清理软件会周期性硬删未签名 app（实测教训）；
# ad-hoc 固定代码身份后：①不再被清理软件误判误删；②macOS TCC 授权（文件与文件夹等）
# 绑定稳定身份，重装/升级不再丢授权。
# 排障实录：直接签会报 "unsealed contents present in the bundle root"——cp 自源路径的
# 扩展属性（xattr）残留所致；先 xattr -cr 清空再用 --deep 递归签（node/panel-shell 等一并覆盖）。
if command -v codesign >/dev/null 2>&1; then
  echo "==> ad-hoc 签名 .app（固定代码身份，防清理软件误删）"
  xattr -cr "$STAGE" 2>/dev/null || true
  codesign --force --deep --sign - "$STAGE" 2>&1 | head -3 || echo "!! 签名失败（不阻塞，继续打包）"
else
  echo "!! 无 codesign，跳过签名"
fi

# ============== ⑧ DMG 打包（标准拖拽安装布局） ==============
echo "==> 组装 DMG 暂存目录"
mkdir -p "$DMG_STAGING/.background"
cp -R "$STAGE" "$DMG_STAGING/${APP_NAME}.app"
ln -s /Applications "$DMG_STAGING/Applications"
cp "$STAGE/Contents/MacOS/uninstall.command" "$DMG_STAGING/卸载.command"
chmod +x "$DMG_STAGING/卸载.command"

cat > "$DMG_STAGING/使用说明.txt" << 'README'
MetaForge 智能体平台客户端 —— 安装说明（macOS）
================================================

【安装】
  1. 把「MetaForge.app」拖到右侧的「Applications」文件夹
  2. 到「启动台 / 应用程序」打开 MetaForge
     （首次打开若提示"无法验证开发者"：右键 .app →「打开」→ 再点「打开」，仅需一次）
  3. 首次打开会弹出配对窗口——去网页端「智能体平台 → 左侧导航「我的设备」」点「生成配对码」，
     把 6 位数字填进弹窗即可完成配对

【安装后 = 完整客户端】
  · 主窗口就是完整平台：对话、工作台、我的设备等全部功能；登录一次后续打开免登录
  · 桥接状态面板：菜单「窗口 → 桥接状态面板」（或 ⌘B）——连接状态、任务流水一目了然
  · 后台守护开机自启、断网自动重连；在平台对话里对 AI 说：「帮我在桌面建个文件夹」等
  · 每次执行前都会在对话中弹出确认卡，批准后才真正执行；删除默认进废纸篓可恢复

【从旧版「TeleAgent助手」升级】
  · 本版 App 已更名 MetaForge；安装本包后，旧「TeleAgent助手.app」可拖入废纸篓
  · 配对/配置全部自动继承（守护目录未变），无需重新配对

【安全边界】
  白名单 21 种操作（文件创建/改名/删除/读改、窗口、通知、截图等，删除可从废纸篓恢复；
  键鼠/终端/脚本须「全权档」手动开启）。无任意命令执行；路径限制在你的用户主目录内；
  全部动作记录在平台审计日志与 ~/Library/Logs/teleagent-bridge.log，可审计。

【架构说明】
  守护进程（AI 操控电脑的本体）安装在
  ~/Library/Application Support/TeleAgentBridge/runtime/，开机自起；
  本 .app 是它的客户端壳——删掉壳不影响 AI 操控，重装壳会自动恢复一切。

【卸载】
  双击本 DMG 里的「卸载.command」（停止后台服务并移除自启），
  然后把应用程序里的 MetaForge 拖入废纸篓。

【架构】本包为 Intel (x64)。Apple Silicon (M 系列芯片) 需在对应机器上构建。
README

# 背景图（若生成资源存在则转换；否则跳过——Finder 用默认白底）
if [[ -f "$BG_SRC" ]]; then
  # 转换为 PNG 并缩到常见窗口比例
  sips -s format png "$BG_SRC" --resampleWidth 1440 --out "$DMG_STAGING/.background/background.png" >/dev/null 2>&1 || true
fi

# 计算动态大小（raw dmg 需比内容大一些余量）
SIZE_BYTES=$(du -sk "$DMG_STAGING" | cut -f1)
SIZE_KB=$(( SIZE_BYTES * 12 / 10 + 20480 ))
echo "==> 创建 raw DMG（${SIZE_KB}KB 余量）"
rm -f "$DMG_RAW"
hdiutil create -srcfolder "$DMG_STAGING" -volname "$VOL_NAME" -fs HFS+ -format UDRW -size ${SIZE_KB}k "$DMG_RAW" -quiet

# 设置 Finder 窗口布局说明：
#   布局（背景图/图标定位）需要「Finder 自动化」授权弹窗，无人值守/CI 环境不可用且会卡死构建——
#   故跳过 AppleScript 布局，产出标准 DMG（双击打开即为 .app + Applications 拖拽安装，完全可用）。
#   如需精致布局：本机手动执行一次 `osascript` 授权（系统设置→隐私与安全性→自动化→允许终端控制 Finder）后重跑。
echo "==> 跳过 Finder 布局（标准 DMG 布局，见注释）"

# 压缩为分发格式（UDZO zlib 压缩）
echo "==> 压缩为分发 DMG"
rm -f "$DMG_OUT"
hdiutil convert "$DMG_RAW" -format UDZO -imagekey zlib-level=9 -o "$DMG_OUT" -quiet
xattr -c "$DMG_OUT" 2>/dev/null || true   # 清除 quarantine 属性（本机构建）

# ⑧ zip 备用格式（保留）
ditto -c -k --keepParent "$STAGE" "$OUT_DIR/${APP_NAME}.zip"

echo "==> 完成："
du -h "$DMG_OUT" | awk '{print "   " $2 "  " $1}' | sed 's/^ *//'
echo "   $DMG_OUT"
du -h "$OUT_DIR/${APP_NAME}.zip" | awk '{print "   " $2 "  " $1}' | sed 's/^ *//'
echo "   $OUT_DIR/${APP_NAME}.zip"
rm -rf "$WORK"
