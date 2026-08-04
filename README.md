# AI 島桌面助手（行動代理 Bridge）

讓 AI 島的分身能在**你自己的電腦**上執行白名單本機工具（目前：讀寫指定資料夾內的檔案）。

## 運作方式

```
AI 島（雲端）分身決定要動本機 → 排進命令佇列
  → 桌面助手輪詢 /api/agent/bridge/poll（帶你的裝置權杖）領到命令
  → 在你電腦上執行（只限白名單資料夾）
  → POST /api/agent/bridge/result 回報結果 → 分身看到結果
```

**安全設計**：
- 檔案工具（`filesystem.list/read/write`）**只能動你設定的白名單資料夾（`root`）底下**，擋 `..` 穿越與絕對路徑逃逸。
- 對外/破壞性、寫入動作在**雲端就已經過你逐項批准**才會排進佇列。
- `browser.*` / `system.run_command` 這版**尚未實作**，收到一律回明確錯誤、不會亂跑（下一版補）。
- 裝置權杖可隨時在 AI 島 `/agent` 撤銷；撤銷後桌面助手會自動停止。

## 使用（開發／免打包版）

需 **Node 18+**（內建 fetch）。

1. 到 AI 島 `/agent` →「配對這台電腦」，取得**裝置權杖**。
2. 複製 `config.example.json` 成 `config.json`，填 `token` 與 `root`（白名單資料夾）。
   （或改用環境變數 `AI_BRIDGE_TOKEN` / `AI_BRIDGE_ROOT` / `AI_BRIDGE_URL`。）
3. 執行：

```bash
npm start
```

看到「已啟動 + 白名單資料夾」就是連上了。分身在雲端派本機工具時，這裡會印出 `✓ filesystem.read` 等紀錄。

## 打包成單一執行檔（免裝 Node）

用 **Node SEA**（Node 20+ 內建）把 `index.js` 打包成單一可執行檔：

```bash
npm run build     # 在哪個作業系統跑，就產出那個系統的檔
```

- **Windows**：在 Windows 跑 → `ai-island-bridge.exe`。
- **macOS / Linux**：在該系統跑 → 對應的執行檔。

### 三平台一次搞定（不用自己有 Mac）
推一個 `v*` tag 或到 Actions 手動 Run `release.yml` → GitHub Actions 用 **Windows / macOS / Linux 三種雲端 runner** 各打包一份、上傳到 **Releases**。**`macos-latest` 免費幫你 build Mac 版**，所以你**不需要擁有 Mac**。

```bash
git tag v0.1.0 && git push origin v0.1.0
```

### 為什麼沒有 iOS？
iOS 的沙盒**禁止**這支程式的核心功能（讀寫任意資料夾、執行終端指令、常駐背景），所以 **iOS 做不出等效的桌面助手**，也不是硬體問題——是平台限制。未來「手機控制電腦」時，iOS 只當**遠端/語音觸發端**（就是用 Safari 開 AI 島網頁，不需要原生 App）。

### 簽章
- **Windows**：未簽章的 exe 首次執行 SmartScreen 會提示（更多資訊→仍要執行）。正式簽章需買憑證。
- **macOS**：CI 產出的是 ad-hoc 簽章，首次執行**右鍵→打開**；正式 notarization 需 Apple Developer 帳號（$99/年）。

## 狀態

- ✅ 輪詢 + 回報 + `filesystem.list/read/write`（白名單資料夾）
- ✅ `system.run_command`（**預設停用**；`config.allowCommands` 設白名單如 `["npm","git","node"]` 才開；擋 shell 串接/重導向；限白名單資料夾內執行）
- ✅ `browser.*`（open/click/type/screenshot，Playwright headless）——**延遲載入**，要用先 `npm i playwright && npx playwright install chromium`（沒裝時收到會回明確錯誤、不影響其他工具）
- ✅ `android.*`（list_devices/open_url/open_app/home/back/screenshot，透過 **adb**）——需安裝 Android Platform Tools 並把 `adb` 加入 PATH、手機開 USB 偵錯並授權。**低風險六件、禁任意點擊/輸入密碼**；`execFileSync` 不經 shell 杜絕注入。
- ✅ 打包：`npm run build`（Node SEA）；三平台 release 見 `.github/workflows/release.yml`
- ✅ 自適應輪詢（忙碌次秒級、閒置退避省流量）；真 Realtime/WebSocket 需 device-token→JWT 或專用 WS server（另立架構）
- ＊緊急停止：AI 島端「⏹ 全部停止」會把待辦命令整批取消，桌面助手下次輪詢就不會再領到。
