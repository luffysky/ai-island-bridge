#!/usr/bin/env node
"use strict";
// AI 島桌面助手（Bridge 客戶端）MVP。
// 流程：輪詢 AI 島 /api/agent/bridge/poll（帶 device token）→ 執行白名單本機工具 → POST /bridge/result 回報。
// 安全先行：檔案工具只在「白名單資料夾（root）」內動；未實作的工具一律回明確錯誤、絕不亂跑。
const fs = require("fs");
const path = require("path");

function readConfig() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, "config.json"), "utf8")); }
  catch { return {}; }
}
const cfg = readConfig();
const BASE_URL = String(process.env.AI_BRIDGE_URL || cfg.url || "https://ai-island-web.snowrealm.pet").replace(/\/+$/, "");
const TOKEN = String(process.env.AI_BRIDGE_TOKEN || cfg.token || "");
const ROOT = path.resolve(String(process.env.AI_BRIDGE_ROOT || cfg.root || process.cwd()));
const POLL_MS = Math.max(1500, Number(process.env.AI_BRIDGE_POLL_MS || cfg.pollMs) || 3000);
const MAX_READ = 100_000;   // 讀檔回傳上限（字元）
const MAX_FILE = 300_000;   // 允許讀的檔案大小上限（bytes）

if (typeof fetch !== "function") {
  console.error("需要 Node 18+（內建 fetch）。請升級 Node。");
  process.exit(1);
}
if (!TOKEN) {
  console.error("缺 device token。到 AI 島 /agent →「配對這台電腦」取得，寫進 config.json 的 token，或設環境變數 AI_BRIDGE_TOKEN。");
  process.exit(1);
}

// 白名單：把 args.path 解析成絕對路徑，且必須落在 ROOT 之內（擋 .. 穿越 / 絕對路徑逃逸）。
function safePath(p) {
  const abs = path.resolve(ROOT, String(p || "."));
  if (abs !== ROOT && !abs.startsWith(ROOT + path.sep)) {
    throw new Error(`超出允許的資料夾（只允許 ${ROOT} 底下）`);
  }
  return abs;
}

const executors = {
  "filesystem.list": async (args) => {
    const dir = safePath(args.path);
    const entries = fs.readdirSync(dir, { withFileTypes: true }).slice(0, 500)
      .map((e) => ({ name: e.name, type: e.isDirectory() ? "dir" : "file" }));
    return { path: dir, count: entries.length, entries };
  },
  "filesystem.read": async (args) => {
    const file = safePath(args.path);
    const st = fs.statSync(file);
    if (st.isDirectory()) throw new Error("這是資料夾，不是檔案");
    if (st.size > MAX_FILE) throw new Error(`檔案過大（${st.size} bytes，上限 ${MAX_FILE}）`);
    const content = fs.readFileSync(file, "utf8");
    return { path: file, size: st.size, content: content.slice(0, MAX_READ), truncated: content.length > MAX_READ };
  },
  "filesystem.write": async (args) => {
    // write 屬 risk=write，伺服器端已在派發前經使用者 approval；這裡仍限白名單資料夾。
    const file = safePath(args.path);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, String(args.content ?? ""), "utf8");
    return { path: file, written: true, bytes: Buffer.byteLength(String(args.content ?? "")) };
  },
};
const NOT_IMPLEMENTED = new Set(["browser.open", "browser.click", "browser.type", "browser.screenshot", "system.run_command"]);

async function report(callId, ok, result) {
  try {
    await fetch(`${BASE_URL}/api/agent/bridge/result`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ callId, ok, result }),
    });
  } catch (e) { console.error("回報失敗:", e.message); }
}

async function runCall(c) {
  let ok = true, result;
  try {
    const ex = executors[c.tool];
    if (ex) result = await ex(c.args || {});
    else if (NOT_IMPLEMENTED.has(c.tool)) { ok = false; result = { error: `此桌面助手版本尚未實作「${c.tool}」（下一版補上）` }; }
    else { ok = false; result = { error: `未知工具：${c.tool}` }; }
  } catch (e) { ok = false; result = { error: String(e && e.message || e) }; }
  await report(c.id, ok, result);
  console.log(`${ok ? "✓" : "✗"} ${c.tool} ${ok ? "" : "→ " + (result && result.error || "")}`);
}

let polling = false;
async function poll() {
  if (polling) return;
  polling = true;
  try {
    const r = await fetch(`${BASE_URL}/api/agent/bridge/poll`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    if (r.status === 401) { console.error("device token 無效或已被撤銷，請重新配對。"); process.exit(1); }
    if (!r.ok) return;
    const data = await r.json();
    for (const c of data.calls || []) await runCall(c);
  } catch (e) {
    console.error("poll 錯誤:", e.message);
  } finally { polling = false; }
}

console.log(`AI 島桌面助手已啟動`);
console.log(`  伺服器：${BASE_URL}`);
console.log(`  白名單資料夾：${ROOT}`);
console.log(`  輪詢間隔：${POLL_MS}ms · 已實作：filesystem.list/read/write（browser.*/system.run_command 下一版）`);
setInterval(poll, POLL_MS);
poll();
