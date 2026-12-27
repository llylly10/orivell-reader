/**
 * X 书签一键同步：bird 拉全量书签 → import_bookmarks_json 入 gloss-library 的
 * SQLite（按 URL 去重，新内容走完整 build_content 格式）→ import-x-bookmarks
 * 把 SQLite 推到 Neon。进度写 gloss-library/data/x-sync-status.json，
 * 设置页轮询它看进度。
 *
 * 跑法：node scripts/sync-x-bookmarks.mjs（/api/x-sync 会分离拉起，也可手动跑）
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const GL = "D:/shujia/gloss-library";
const GU = "D:/shujia/gloss-upstream";
const PY = [
  process.env.GLOSS_PY,
  `${GL}/.venv/Scripts/python.exe`,
  "C:/Users/Administrator/.workbuddy/binaries/python/envs/default/Scripts/python.exe",
].filter(Boolean).find((p) => existsSync(p));
const STATUS = `${GL}/data/x-sync-status.json`;
const USER_ID = process.env.GLOSS_USER_ID || "user_3L5fuAOEc9L4CDjPa8EQc83Yh49";

const status = (patch) => {
  let prev = {};
  try {
    prev = JSON.parse(readFileSync(STATUS, "utf8"));
  } catch {}
  writeFileSync(STATUS, JSON.stringify({ ...prev, ...patch, at: Date.now() }, null, 2));
};

// 30 分钟内的旧同步视为仍在进行，拒绝并发
const prev = existsSync(STATUS) ? JSON.parse(readFileSync(STATUS, "utf8")) : {};
if (prev.running && Date.now() - (prev.at ?? 0) < 30 * 60_000) {
  console.log("已有一次同步在进行中（状态文件未清除）。");
  process.exit(0);
}

if (!PY) {
  status({ running: false, done: false, lines: [], error: "找不到 Python 解释器 - 装一个 venv 到 gloss-library/.venv，或用 GLOSS_PY 环境变量指定。", step: "fetch" });
  console.log("找不到 Python 解释器。");
  process.exit(1);
}

if (!existsSync(`${GL}/.x_token`)) {
  status({ running: false, done: false, lines: [], error: "缺少 .x_token 凭证 - 先跑一次 fetch-x.bat 或 save_token.py 生成。", step: "fetch" });
  console.log("缺少 .x_token。");
  process.exit(1);
}

status({ running: true, at: Date.now(), step: "fetch", error: null, lines: [], result: null, done: false, finishedAt: null });

function run(step, cmd, cwd, extraEnv = {}) {
  return new Promise((resolve) => {
    status({ step });
    let tail = [];
    const push = (d) => {
      tail = [...tail, ...d.toString().split(/\r?\n/).map((s) => s.trim()).filter(Boolean)].slice(-10);
      status({ lines: tail });
    };
    const p = spawn(cmd[0], cmd.slice(1), { cwd, env: { ...process.env, ...extraEnv } });
    p.stdout.on("data", push);
    p.stderr.on("data", push);
    p.on("close", (code) => resolve({ code: code ?? -1, tail }));
    p.on("error", (e) => {
      push(`启动子进程失败：${e.code || e.message}`);
      resolve({ code: -1, tail });
    });
  });
}

const why = (r) => (r.tail.length ? r.tail.slice(-2).join(" ") : "子进程没有任何输出");

let r = await run("fetch", [PY, "scripts/fetch_bookmarks.py"], GL);
if (r.code !== 0) {
  status({ running: false, done: false, error: `拉取书签失败：${why(r)}` });
  process.exit(1);
}

r = await run("sqlite", [PY, "scripts/import_bookmarks_json.py", "bookmarks_raw.json"], GL);
if (r.code !== 0) {
  status({ running: false, done: false, error: `写入 gloss-library 失败：${why(r)}` });
  process.exit(1);
}

r = await run("neon", [process.execPath, "--experimental-sqlite", "scripts/import-x-bookmarks.js"], GU, { GLOSS_USER_ID: USER_ID });
if (r.code !== 0) {
  status({ running: false, done: false, error: `推送到 Neon 失败：${why(r)}` });
  process.exit(1);
}

status({ running: false, done: true, finishedAt: Date.now() });
console.log("同步完成。");
