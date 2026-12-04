/**
 * 卡农论坛抓取端 —— 运行在 GitHub Actions（微软 Azure 出口 IP，未被论坛 WAF 拉黑）
 * 只负责抓两个板块的列表页 HTML，POST 给 Cloudflare Worker 的 /ingest 接口。
 * 过滤、AI 判定、推送逻辑全部留在 Worker 里，规则不变。
 *
 * 注意：Node 24 的 fetch 在 GitHub Actions 上默认走 IPv6 会失败，
 * 故抓取改用 curl（IPv4 优先，沙箱已验证 Cookie 握手流程可用）。
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync } from "node:fs";
const exec = promisify(execFile);

const WORKER_URL = process.env.WORKER_URL || "https://kanong.865468821.workers.dev/ingest";
const INGEST_TOKEN = process.env.INGEST_TOKEN || "";
const FORUM = "https://www.51kanong.com/yh-169-1.htm"; // 羊毛交流
const FORUM2 = "https://www.51kanong.com/yh-282-1.htm"; // 羊毛专区
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/** 用 curl 带 Cookie 握手抓取：第一次拿 Set-Cookie，正文过小则带 Cookie 重取 */
async function curlGet(url, extra) {
  // 用 -sS 显示错误、-L 跟随跳转、忽略退出码（HTTP 错误也可能带正文）
  const args = ["-4", "-sS", "-L", "-m", "25", "-A", UA, ...(extra || []), url];
  let stderr = "";
  try {
    const r = await exec("curl", args, { maxBuffer: 4 * 1024 * 1024 });
    stderr = r.stderr || "";
  } catch (e) {
    stderr = (e.stderr || "").toString();
    // 非 0 退出码仍可能有正文文件，继续尝试读取
  }
  return stderr;
}

async function grab(url) {
  try {
    // 第一次请求：拿 Cookie 和正文
    let err = await curlGet(url, ["-D", "/tmp/h.txt", "-o", "/tmp/b1.html"]);
    let text = "";
    try { text = readFileSync("/tmp/b1.html", "utf8"); } catch (_) {}
    if (text.length >= 3000) return text;
    if (err.trim()) console.error(`curl1[${url}]: ${err.trim().slice(0, 200)}`);
    // 正文过小（跳转页），提取 Cookie 后重取
    let cookie = "";
    try {
      const h = readFileSync("/tmp/h.txt", "utf8");
      cookie = h.split(/\r?\n/).filter((l) => /^set-cookie:/i.test(l))
        .map((l) => l.replace(/^set-cookie:\s*/i, "").split(";")[0].trim()).join("; ");
    } catch (_) {}
    err = await curlGet(url, ["-H", "Cookie: " + cookie, "-H", "Referer: " + FORUM, "-o", "/tmp/b2.html"]);
    try { text = readFileSync("/tmp/b2.html", "utf8"); } catch (_) {}
    if (err.trim()) console.error(`curl2[${url}]: ${err.trim().slice(0, 200)}`);
    return text;
  } catch (e) {
    console.error(`抓取失败 ${url}:`, String(e && e.message || e).slice(0, 300));
    return "";
  }
}

(async () => {
  const main = await grab(FORUM);
  const spec = await grab(FORUM2);
  console.log(`抓取结果: 交流 ${main.length} 字节, 专区 ${spec.length} 字节`);
  if (!main && !spec) { console.error("两个板块都抓失败，本轮跳过"); process.exit(0); }
  // POST 给 Worker 用 curl（同样避开 Node fetch 的 IPv6 问题）
  const payload = JSON.stringify({ main, spec });
  try {
    const { stdout } = await exec("curl", [
      "-4", "-s", "-m", "60", "-w", "\n%{http_code}", "-X", "POST",
      "-H", "Content-Type: application/json", "-H", "X-Ingest-Token: " + INGEST_TOKEN,
      "--data-binary", "@-", WORKER_URL,
    ], { input: payload, maxBuffer: 2 * 1024 * 1024 });
    const idx = stdout.lastIndexOf("\n");
    const code = stdout.slice(idx + 1).trim();
    const body = stdout.slice(0, idx);
    console.log(`Worker 响应 ${code}:`, body.slice(0, 800));
    if (code !== "200") process.exit(1);
  } catch (e) {
    console.error("POST 给 Worker 失败:", String(e && e.message || e).slice(0, 300));
    process.exit(1);
  }
})();
