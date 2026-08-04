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

## 打包成 Windows `.exe`（免裝 Node）

之後用 Node SEA（`--experimental-sea-config`）或 `pkg` 打包成單一 `.exe`，放到 **Releases**；使用者下載 zip、填 `config.json`、雙擊執行即可。（待 §2.9.5）

## 狀態

- ✅ 輪詢 + 回報 + `filesystem.list/read/write`（白名單資料夾）
- ✅ `system.run_command`（**預設停用**；`config.allowCommands` 設白名單如 `["npm","git","node"]` 才開；擋 shell 串接/重導向；限白名單資料夾內執行）
- ✅ `browser.*`（open/click/type/screenshot，Playwright headless）——**延遲載入**，要用先 `npm i playwright && npx playwright install chromium`（沒裝時收到會回明確錯誤、不影響其他工具）
- ⬜ Windows `.exe` 打包、Android ADB、Realtime/WebSocket 傳輸
- ＊緊急停止：AI 島端「⏹ 全部停止」會把待辦命令整批取消，桌面助手下次輪詢就不會再領到。
