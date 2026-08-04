// 用 Node SEA（Single Executable App，Node 20+ 內建）把 index.js 打包成單一可執行檔。
// 在哪個作業系統跑，就產出那個系統的檔（Windows→.exe / macOS→mach-o / Linux→elf）。
// → 要三平台都有，用 GitHub Actions 的 matrix（windows/macos/ubuntu）各跑一次即可，不用自己有 Mac。
import { execSync } from "node:child_process";
import fs from "node:fs";

const isWin = process.platform === "win32";
const isMac = process.platform === "darwin";
const out = "ai-island-bridge" + (isWin ? ".exe" : "");
const FUSE = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";

function run(cmd) { console.log("＄", cmd); execSync(cmd, { stdio: "inherit" }); }

// 1) 產生 SEA blob
run("node --experimental-sea-config sea-config.json");

// 2) 複製本機 node 執行檔當殼
fs.copyFileSync(process.execPath, out);

// 3) macOS 先移除既有簽章（注入後才不會壞）
if (isMac) { try { run(`codesign --remove-signature "${out}"`); } catch { /* ignore */ } }

// 4) 把 blob 注入殼
let inject = `npx -y postject "${out}" NODE_SEA_BLOB sea-prep.blob --sentinel-fuse ${FUSE}`;
if (isMac) inject += " --macho-segment-name NODE_SEA";
run(inject);

// 5) macOS ad-hoc 重簽（本機可跑；正式散布要 Apple Developer 帳號做 notarization）
if (isMac) { try { run(`codesign --sign - "${out}"`); } catch { /* ignore */ } }

console.log(`\n✅ 打包完成：${out}`);
console.log("   把它連同 config.json 一起給使用者；填 token 與白名單資料夾即可雙擊執行（免裝 Node）。");
console.log("   ＊browser.* 需另裝 Playwright（打包檔不含），filesystem/system 工具內建可用。");
