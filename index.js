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
// system.run_command 白名單：空＝停用（安全預設）。config.allowCommands 或 AI_BRIDGE_ALLOW_CMDS=npm,git,node
const ALLOW_CMDS = (Array.isArray(cfg.allowCommands) ? cfg.allowCommands
  : String(process.env.AI_BRIDGE_ALLOW_CMDS || "").split(",")).map((s) => String(s).trim().toLowerCase()).filter(Boolean);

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
  // system.run_command 屬 risk=dangerous，伺服器端已強制 approval；這裡再加白名單＋擋 shell 串接（縱深防禦）。
  "system.run_command": async (args) => {
    const command = String(args.command || "").trim();
    if (!command) throw new Error("缺 command");
    if (!ALLOW_CMDS.length) throw new Error("system.run_command 未啟用：在 config.json 設 allowCommands 白名單（如 [\"npm\",\"git\",\"node\"]）才開");
    if (/[;&|`$><\n\r]/.test(command)) throw new Error("指令含不允許的字元（禁止 ; & | ` $ 重導向/串接）");
    const exe = command.split(/\s+/)[0].toLowerCase().replace(/^.*[\\/]/, "").replace(/\.(exe|cmd|bat)$/, "");
    if (!ALLOW_CMDS.includes(exe)) throw new Error(`指令「${exe}」不在白名單 allowCommands`);
    const { exec } = require("child_process");
    return await new Promise((resolve) => {
      exec(command, { cwd: ROOT, timeout: 60_000, maxBuffer: 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
        resolve({ command, exitCode: err ? (err.code ?? 1) : 0, stdout: String(stdout).slice(0, 20_000), stderr: String(stderr).slice(0, 10_000) });
      });
    });
  },
  "browser.open": async (args) => {
    const url = String(args.url || "");
    if (!/^https?:\/\//.test(url)) throw new Error("url 需 http(s):// 開頭");
    const page = await getPage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForTimeout(800);
    const text = String(await page.evaluate(() => document.body && document.body.innerText || "")).replace(/\s+/g, " ").trim().slice(0, 4000);
    return { url: page.url(), title: await page.title(), text };
  },
  "browser.click": async (args) => {
    const page = await getPage();
    await page.getByText(String(args.text || ""), { exact: false }).first().click({ timeout: 10_000 });
    await page.waitForTimeout(500);
    return { clicked: args.text, url: page.url(), title: await page.title() };
  },
  "browser.type": async (args) => {
    const page = await getPage();
    const sel = String(args.selector || ""), t = String(args.text || "");
    let loc = page.locator(sel).first();
    try { await loc.waitFor({ timeout: 1500 }); }
    catch { loc = page.getByPlaceholder(sel).or(page.getByLabel(sel)).first(); }
    await loc.fill(t, { timeout: 10_000 });
    return { typed: t, into: sel };
  },
  "browser.screenshot": async () => {
    const page = await getPage();
    const buf = await page.screenshot({ type: "png" });
    return { image_base64: buf.toString("base64"), url: page.url() };
  },
  // ── Android（adb）2.9.6：低風險六件。用 execFileSync + 參數陣列（不經 shell）杜絕注入；禁任意點擊/輸入密碼。──
  "android.list_devices": async () => {
    const out = adbRun(["devices", "-l"]).toString();
    const devices = out.split(/\r?\n/).slice(1).map((l) => l.trim()).filter((l) => l && !l.startsWith("*"))
      .map((l) => { const id = l.split(/\s+/)[0]; return { id, info: l }; }).filter((d) => d.id);
    return { count: devices.length, devices };
  },
  "android.open_url": async (args) => {
    const url = String(args.url || "");
    if (!/^https?:\/\//.test(url)) throw new Error("url 需 http(s):// 開頭");
    adbRun([...adbTarget(args), "shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", url]);
    return { opened: url };
  },
  "android.open_app": async (args) => {
    const pkg = String(args.packageName || "");
    if (!/^[a-zA-Z][a-zA-Z0-9_.]+$/.test(pkg)) throw new Error("packageName 格式不正確");
    adbRun([...adbTarget(args), "shell", "monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"]);
    return { opened: pkg };
  },
  "android.home": async (args) => { adbRun([...adbTarget(args), "shell", "input", "keyevent", "3"]); return { ok: true }; },
  "android.back": async (args) => { adbRun([...adbTarget(args), "shell", "input", "keyevent", "4"]); return { ok: true }; },
  "android.screenshot": async (args) => {
    const buf = adbRun([...adbTarget(args), "exec-out", "screencap", "-p"], { maxBuffer: 16 * 1024 * 1024 });
    return { image_base64: buf.toString("base64") };
  },
};
// adb 目標手機（省略＝第一台）；execFileSync 不經 shell → deviceId 不會被注入。
function adbTarget(args) { const id = String((args && args.deviceId) || "").trim(); return id ? ["-s", id] : []; }
function adbRun(args, opts = {}) {
  const { execFileSync } = require("child_process");
  try { return execFileSync("adb", args, { timeout: 20_000, windowsHide: true, ...opts }); }
  catch (e) {
    if (e && e.code === "ENOENT") throw new Error("找不到 adb：請安裝 Android Platform Tools 並把 adb 加入 PATH");
    throw new Error(String((e && (e.stderr || e.message)) || e).slice(0, 300));
  }
}
const NOT_IMPLEMENTED = new Set();   // 目前工具都有實作；保留給未來 stub

// 桌面瀏覽器（Playwright）：延遲載入——只有真的用到 browser.* 才需要裝，base 安裝保持輕量。
let _browser = null, _page = null;
async function getPage() {
  if (_page) { try { await _page.title(); return _page; } catch { _page = null; _browser = null; } }
  let pw;
  try { pw = require("playwright"); }
  catch { throw new Error("要用 browser.* 需先安裝：npm i playwright && npx playwright install chromium"); }
  _browser = await pw.chromium.launch({ headless: true });
  const ctx = await _browser.newContext({ locale: "zh-TW", viewport: { width: 1280, height: 900 } });
  _page = await ctx.newPage();
  return _page;
}
process.on("exit", () => { try { if (_browser) _browser.close(); } catch { /* ignore */ } });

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
  if (polling) return 0;
  polling = true;
  try {
    const r = await fetch(`${BASE_URL}/api/agent/bridge/poll`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    if (r.status === 401) { console.error("device token 無效或已被撤銷，請重新配對。"); process.exit(1); }
    if (!r.ok) return 0;
    const data = await r.json();
    const calls = data.calls || [];
    for (const c of calls) await runCall(c);
    return calls.length;
  } catch (e) {
    console.error("poll 錯誤:", e.message);
    return 0;
  } finally { polling = false; }
}

// 2.9.7 自適應輪詢：有工作→立刻再撈（次秒級延遲）；閒置→逐步退避到上限，省流量。
// （真 Supabase Realtime/WebSocket 需 device-token→JWT 或專用 WS server，屬另立架構工程。）
const FAST_MS = 700;
const MAX_MS = Math.max(POLL_MS, 6000);
let idle = 0;
async function loop() {
  const n = await poll();
  idle = n > 0 ? 0 : idle + 1;
  const delay = n > 0 ? FAST_MS : Math.min(POLL_MS + idle * 500, MAX_MS);
  setTimeout(loop, delay);
}

console.log(`AI 島桌面助手已啟動`);
console.log(`  伺服器：${BASE_URL}`);
console.log(`  白名單資料夾：${ROOT}`);
console.log(`  自適應輪詢：忙 ${FAST_MS}ms／閒 ${POLL_MS}–${MAX_MS}ms · filesystem.list/read/write ✓ · system.run_command ${ALLOW_CMDS.length ? "✓ 白名單:" + ALLOW_CMDS.join("/") : "（未啟用）"} · browser.* ✓（需 Playwright）· android.* ✓（需 adb）`);
loop();
