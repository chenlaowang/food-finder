/* 觅食 · 本地“自动搜口碑”助手（零依赖，Node 18+）
 * 用法：在 food-finder 目录执行 `node server.js`（或双击 start.bat）
 * 打开 http://127.0.0.1:8787 ，或者保持助手运行，GitHub Pages 页面也能调用 /api/evidence
 *
 * 说明：小红书/抖音/大众点评/美团没有面向个人的开放搜索接口，直接爬需要登录 Cookie
 *       和签名。这里改用头条搜索的公开索引，抓取“微头条网友评价”和“探店视频”结果
 *       作为自动口碑证据，并标注每条内容的实际来源平台。
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '127.0.0.1'; // 部署到云服务器时设 HOST=0.0.0.0；端口用 PORT
const ROOT = __dirname;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CACHE_TTL = 30 * 60 * 1000;
const cache = new Map();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const strip = (s) => s
  .replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, ' ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&ensp;|&#0183;|&nbsp;|&emsp;|&#x27;/g, ' ')
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/\s+/g, ' ').trim();

function parseToutiaoCards(html) {
  const out = [];
  for (const raw of html.split('class="result-content"').slice(1)) {
    const p = raw.slice(0, 24000);
    const logM = p.match(/data-log-extra="([^"]*)"/);
    let log = {};
    if (logM) { try { log = JSON.parse(logM[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&')); } catch (_) { /* ignore */ } }
    const text = strip(p).replace(/^data-i="\d+">\s*/, '');
    out.push({ host: String(log.host || ''), url: String(log.url || ''), text });
  }
  return out;
}

async function toutiaoSearch(query, pd) {
  const url = 'https://so.toutiao.com/search?dvpf=pc' + (pd ? '&pd=' + encodeURIComponent(pd) : '') + '&keyword=' + encodeURIComponent(query);
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error('头条搜索 HTTP ' + res.status);
  const html = await res.text();
  if (html.length < 20000) throw new Error('头条搜索返回异常（可能被限流）');
  return parseToutiaoCards(html);
}

const REVIEW_RE = /好吃|难吃|推荐|排队|味道|口感|环境|服务|人均|性价比|踩雷|避雷|探店|必吃|不错|一般|踩坑|正宗|新鲜|油腻|咸|辣|份量|分量|预制菜|价格|偏贵|便宜|值得|喜欢|失望|回购|打卡|还行|网红|宝藏|不推荐/;
const JUNK_RE = /加盟|招商|代理|招聘|官网|关于我们|首页|采购|供应|批发|有限公司|品牌故事|商标|创业|开店|培训|技术转让|底料|调料|设备|餐饮管理|旗舰店|连锁大全|许可/;
const PLATFORM_HOSTS = [
  [/douyin\.com|iesdouyin/i, '抖音'],
  [/xiaohongshu\.com|xhslink/i, '小红书'],
  [/dianping\.com/i, '大众点评'],
  [/meituan\.com|meituan\.net/i, '美团'],
  [/bilibili\.com/i, 'B站视频'],
  [/toutiao\.com/i, '头条网友'],
];

function platformOf(host, fallback) {
  for (const [re, name] of PLATFORM_HOSTS) if (re.test(host)) return name;
  return fallback || '综合';
}

function coreName(name) {
  return String(name || '').replace(/[（(][^）)]*[）)]/g, '').trim() || String(name || '').trim();
}

function pickEvidence(name, cards, fallbackPlatform, limit) {
  const out = [];
  const seen = new Set();
  const tokens = [...new Set([String(name || '').trim(), coreName(name)])].filter(t => t.length >= 2);
  for (const c of cards) {
    let text = String(c.text || '').replace(/\s+/g, ' ').replace(/<[a-z!/][^>]*$/i, '').trim();
    if (!text || text.length < 8) continue;
    if (!tokens.some(t => text.includes(t))) continue;
    if (JUNK_RE.test(text) && !REVIEW_RE.test(text)) continue;
    // 去掉结尾的站点域名 / “反馈”等噪音
    text = text.replace(/\s*(www\.[a-z0-9.-]+|[a-z0-9-]+\.(com|cn|net|org))(\s*反馈)?\s*$/i, '').trim();
    text = text.replace(/\s*反馈\s*$/, '').trim();
    if (text.length < 8) continue;
    const key = text.slice(0, 24);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ platform: platformOf(c.host, fallbackPlatform), text: text.slice(0, 240), url: c.url || '' });
    if (out.length >= limit) break;
  }
  return out;
}

async function collectEvidence(name) {
  const q = coreName(name);
  const items = [];
  const errors = [];
  try {
    const cards = await toutiaoSearch(q, 'weitoutiao'); // 网友评价/微头条
    items.push(...pickEvidence(name, cards, '头条网友', 6));
  } catch (e) { errors.push(e.message); }
  await sleep(500);
  try {
    const cards = await toutiaoSearch(q, 'video'); // 探店视频
    items.push(...pickEvidence(name, cards, '综合', 4));
  } catch (e) { errors.push(e.message); }
  if (!items.length) {
    await sleep(500);
    try {
      const cards = await toutiaoSearch(q + ' 评价', ''); // 兜底：带评价词的网页结果
      items.push(...pickEvidence(name, cards, '综合', 6).filter(it => REVIEW_RE.test(it.text)));
    } catch (e) { errors.push(e.message); }
  }
  const seen = new Set();
  const merged = items.filter(it => {
    const k = it.text.slice(0, 24);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { name, query: q, items: merged, errors: merged.length ? [] : errors };
}

function sendJson(res, status, obj) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Private-Network': 'true',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://localhost:' + PORT);
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Allow-Private-Network': 'true',
      });
      res.end();
      return;
    }
    if (u.pathname === '/api/health') return sendJson(res, 200, { ok: true, service: 'food-finder-helper' });
    if (u.pathname === '/api/evidence') {
      const name = String(u.searchParams.get('name') || '').trim().slice(0, 60);
      if (!name) return sendJson(res, 400, { error: '缺少 name 参数' });
      const cached = cache.get(name);
      if (cached && Date.now() - cached.ts < CACHE_TTL) return sendJson(res, 200, Object.assign({ cached: true }, cached.data));
      const data = await collectEvidence(name);
      cache.set(name, { ts: Date.now(), data });
      return sendJson(res, 200, data);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }
    let rel = decodeURIComponent(u.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.normalize(path.join(ROOT, rel));
    if (!file.startsWith(ROOT)) { res.writeHead(403); res.end('Forbidden'); return; }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not Found'); return; }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      res.end(data);
    });
  } catch (e) {
    sendJson(res, 500, { error: '助手内部错误: ' + ((e && e.message) || e) });
  }
});

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  觅食 · 本地自动搜口碑助手已启动');
  console.log('  页面地址: http://' + HOST + ':' + PORT + '/');
  console.log('  保持此窗口开着即可（Ctrl+C 退出）；GitHub Pages 页面也能连上它。');
  console.log('');
});
