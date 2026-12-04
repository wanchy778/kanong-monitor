/**
 * 卡农论坛抓取端 —— 运行在 GitHub Actions（微软 Azure 出口 IP，未被论坛 WAF 拉黑）
 * 只负责抓两个板块的列表页 HTML，POST 给 Cloudflare Worker 的 /ingest 接口。
 * 过滤、AI 判定、推送逻辑全部留在 Worker 里，规则不变。
 */
const WORKER_URL = process.env.WORKER_URL || "https://kanong.865468821.workers.dev/ingest";
const INGEST_TOKEN = process.env.INGEST_TOKEN || "";
const FORUM = "https://www.51kanong.com/yh-169-1.htm"; // 羊毛交流
const FORUM2 = "https://www.51kanong.com/yh-282-1.htm"; // 羊毛专区
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

function headers(cookie) {
  const h = {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9",
  };
  if (cookie) { h["Cookie"] = cookie; h["Referer"] = FORUM; }
  return h;
}

/** 带 Cookie 握手抓取：首次请求拿 Set-Cookie，若正文过小则带 Cookie 重取 */
async function grab(url) {
  let cookie = "";
  try {
    const r1 = await fetch(url, { headers: headers(null), redirect: "follow", signal: AbortSignal.timeout(20000) });
    const parts = [];
    if (typeof r1.headers.getSetCookie === "function") parts.push(...r1.headers.getSetCookie());
    if (!parts.length) {
      const raw = r1.headers.get("set-cookie") || "";
      if (raw) parts.push(...raw.split(/,\s*(?=[A-Za-z0-9_-]+=)/));
    }
    cookie = parts.map((s) => s.split(";")[0].trim()).join("; ");
    let text = await r1.text();
    if (text.length >= 3000) return text;
    const r2 = await fetch(url, { headers: headers(cookie), redirect: "follow", signal: AbortSignal.timeout(20000) });
    text = await r2.text();
    return text;
  } catch (e) {
    console.error(`抓取失败 ${url}:`, String(e && e.message || e));
    return "";
  }
}

(async () => {
  const main = await grab(FORMUM);
  const spec = await grab(FORUM2);
  console.log(`抓取结果: 交流 ${main.length} 字节, 专区 ${spec.length} 字节`);
  if (!main && !spec) { console.error("两个板块都抓失败，本轮跳过"); process.exit(0); }
  try {
    const res = await fetch(WORKER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Ingest-Token": INGEST_TOKEN },
      body: JSON.stringify({ main, spec }),
      signal: AbortSignal.timeout(60000),
    });
    const text = await res.text();
    console.log(`Worker 响应 ${res.status}:`, text.slice(0, 800));
    if (!res.ok) process.exit(1);
  } catch (e) {
    console.error("POST 给 Worker 失败:", String(e && e.message || e));
    process.exit(1);
  }
})();
