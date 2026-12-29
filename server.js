#!/usr/bin/env node
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const trackers = require('./lib/trackers');
const {downloads} = require('./seo/reset-deadlines');
const {timelineCsv} = require('./lib/timeline-csv');
const {initializeDataDir, dataFile} = require('./lib/data-store');
const pleas = require('./lib/pleas');
const {topics, timeline, guide, archiveId, archiveMonths} = require('./seo/topics');
const seo = require('./seo/render');

const publicDir = path.join(__dirname, 'public');
try { initializeDataDir(); }
catch (error) { console.warn(`Runtime data initialization failed (${error.code || error.name}); using available snapshots`); }
const releasePath = path.join(__dirname, 'RELEASE.json');
let release = null;
if (fs.existsSync(releasePath)) {
  const { id, commit, dirty, sha256 } = JSON.parse(fs.readFileSync(releasePath, 'utf8'));
  release = { id, commit, dirty, sha256 };
}
const mime = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
};
const bad = (status, code) => Object.assign(new Error(code), { status, code });

function requestOrigin(req) {
  const host = req.headers.host;
  if (!host || /[\s/\\?#@,]/.test(host)) throw bad(400, 'invalid_host');
  // The deployment proxy sets Host and overwrites X-Forwarded-Proto.
  const https = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https';
  try { return new URL(`${https ? 'https' : 'http'}://${host}`).origin; }
  catch { throw bad(400, 'invalid_host'); }
}

function sameOrigin(req) {
  return req.headers['sec-fetch-site'] !== 'cross-site' &&
    (req.headers.origin === undefined || req.headers.origin === requestOrigin(req));
}

// Legacy aliases redirect before analytics runs. Carry only known channel labels
// to the canonical page, never arbitrary queries, account IDs or ad click IDs.
const campaignSources = new Set((
  'wechat weixin wx 微信 moments wechat_moments wechat-moments wx_moments pengyouquan pyq 朋友圈 微信朋友圈 ' +
  'wechat_mp wechat-mp weixin_mp wx_mp mp_weixin mp_wechat gongzhonghao gzh 公众号 微信公众号 ' +
  'douyin dy 抖音 xiaohongshu xhs rednote 小红书 weibo wb 微博 bilibili bili b23 b站 zhihu 知乎 ' +
  'qq telegram tg x twitter github gh chatgpt chatgpt.com chat.openai.com claude claude.ai ' +
  'perplexity perplexity.ai www.perplexity.ai gemini gemini.google.com copilot copilot.microsoft.com ' +
  'deepseek deepseek.com chat.deepseek.com doubao doubao.com www.doubao.com kimi kimi.com www.kimi.com ' +
  'kimi.moonshot.cn yuanbao yuanbao.tencent.com qwen qwen.ai chat.qwen.ai qianwen.com www.qianwen.com tongyi.aliyun.com grok grok.com'
).split(' '));
function campaignSuffix(url) {
  const tags = [];
  for (const [key, value] of url.searchParams) {
    if (/^(gclid|msclkid|dclid|gbraid|wbraid|bd_vid)$/i.test(key) ||
        (/^utm_medium$/i.test(key) && /^(cpc$|ppc$|cpm$|paid)/i.test(value))) return '?utm_medium=paid';
    if (key.toLowerCase() === 'utm_source') tags.push(value.toLowerCase());
  }
  return tags.length === 1 && campaignSources.has(tags[0]) ? '?utm_source=' + encodeURIComponent(tags[0]) : '';
}

async function readObject(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4096) throw bad(413, 'payload_too_large');
    chunks.push(chunk);
  }
  try {
    const obj = JSON.parse(Buffer.concat(chunks).toString());
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw Error();
    return obj;
  } catch { throw bad(400, 'invalid_json'); }
}

// Ingestion replaces ledger files atomically. Unchanged ledgers only need a stat.
const sitemapDates = new Map();
async function sitemapDate(id) {
  const file = dataFile(id === 'codex' ? 'ledger.json' : id + '-ledger.json');
  const cached = sitemapDates.get(id);
  try {
    const stat = await fs.promises.stat(file, {bigint:true});
    const key = [stat.ino, stat.mtimeNs, stat.size].join('/');
    if (cached?.key === key) return cached.date;
    const ledger = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    const modified = ledger.content_modified_at ?? ledger.updated_at;
    const day = typeof modified === 'string' && modified.match(/^(\d{4}-\d{2}-\d{2})(?:T|$)/)?.[1];
    if (day && new Date(day).toISOString().slice(0, 10) === day) {
      const date = new Date(modified).toISOString().split('T')[0];
      if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        sitemapDates.set(id, {key, date});
        return date;
      }
    }
  } catch { /* Missing or malformed ledgers keep their last valid date. */ }
  return cached?.date;
}

const server = http.createServer(async (req, res) => {
  function send(status, type, body, headers = {}) {
    res.writeHead(status, {
      'content-type': type, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff',
      'x-frame-options': 'SAMEORIGIN', ...headers,
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  }
  const json = (status, data, headers) => send(status, 'application/json; charset=utf-8',
    JSON.stringify(data), { 'cache-control': 'no-store', 'x-robots-tag': 'noindex', ...headers });
  try {
    const origin = requestOrigin(req);
    let url, pathname;
    try {
      if (!req.url.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) throw Error();
      url = new URL(req.url, origin);
      pathname = decodeURIComponent(url.pathname);
      if (/[\x00-\x1f\x7f\\]/.test(pathname) || pathname.startsWith('//')) throw Error();
    } catch { throw bad(400, 'bad_request'); }

    const counter = pathname === '/api/reset-requests';
    const post = req.method === 'POST';
    if (!(req.method === 'HEAD' || req.method === 'GET' || (post && counter))) {
      return json(405, { error: 'method_not_allowed' }, { allow: counter ? 'GET, HEAD, POST' : 'GET, HEAD' });
    }
    if (pathname === '/__health' || pathname === '/api/health') {
      const datasets = trackers.datasetsSummary();
      const payload = { ok: true, generated_at: new Date().toISOString(), datasets, ingest: trackers.ingestSummary() };
      if (pathname === '/__health') Object.assign(payload, {
        uptime_seconds: Math.floor(process.uptime()), dataset: datasets.codex, release,
      });
      return json(200, payload);
    }
    if (downloads.has(pathname)) {
      return send(200, 'text/csv; charset=utf-8', downloads.get(pathname), {
        'content-disposition': `attachment; filename="${pathname.slice(1)}"`, 'x-robots-tag': 'noindex',
      });
    }
    if (pathname === '/timeline.csv') {
      return send(200, 'text/csv; charset=utf-8', timelineCsv(trackers.codexTimelinePayload()), {
        'content-disposition': 'attachment; filename="codex-reset-timeline.csv"',
        'cache-control': 'no-store', 'cloudflare-cdn-cache-control': 'no-store', 'x-robots-tag': 'noindex',
      });
    }
    if (pathname === '/api/timeline') return json(200, trackers.codexTimelinePayload());
    if (counter || pathname === '/api/v1/status' || pathname === '/api/v1/resets') {
      if (post && !sameOrigin(req)) throw bad(403, 'cross_origin_write');
      const body = post ? await readObject(req) : null;
      const raw = post ? body.tracker : url.searchParams.get('tracker');
      const id = trackers.normalizeTrackerId(raw);
      if (!id || (post && typeof raw !== 'string')) throw bad(400, 'invalid_tracker');
      if (counter) {
        const { epochId, pleaMode } = trackers.getTracker(id);
        return json(200, post ? pleas.increment(id, epochId, body.n, pleaMode) : pleas.get(id, epochId, pleaMode));
      }
      if (pathname === '/api/v1/status') return json(200, trackers.statusPayload(id));
      return json(200, trackers.resetsPayload(id, { includeBanked: url.searchParams.get('include_banked') === '1' }));
    }

    const manifest = pathname.match(/^\/(en\/)?(?:(agy|claude)\/)?site\.webmanifest$/);
    if (manifest) {
      const data = seo.webManifest(manifest[2] || 'codex', manifest[1] ? 'en' : 'zh-CN');
      return send(200, mime['.webmanifest'], JSON.stringify(data));
    }
    const rss = pathname.match(/^\/(?:(agy|claude)\/)?feed\.xml$/);
    if (rss) {
      const tracker = rss[1] || 'codex';
      return send(200, 'application/rss+xml; charset=utf-8', seo.rssXml({ origin, tracker }));
    }
    if (pathname === '/robots.txt') return send(200, mime['.txt'], seo.robotsTxt(origin));
    if (pathname === '/llms.txt') return send(200, mime['.txt'], seo.llmsTxt(origin));
    if (pathname === '/sitemap.xml' || pathname === '/sitemap-main.xml') {
      const dates = await Promise.all(trackers.TRACKER_IDS.map(async id => [id, await sitemapDate(id)]));
      return send(200, 'application/xml; charset=utf-8', seo.sitemapXml(origin, Object.fromEntries(dates)), {'cache-control':'public, max-age=300'});
    }

    let redirect;
    const clean = pathname.replace(/\/+$/, '') || '/';
    const english = clean.startsWith('/en/');
    const slug = clean.replace(/^\/(?:en\/)?/, '');
    const prefix = english ? '/en/' : '/';
    if (slug === 'archive') redirect = prefix + timeline;
    else if (slug === 'guide') redirect = prefix + 'guide/codex-reset';
    else if (slug.startsWith('guide/') && !topics.includes(slug)) redirect = prefix + guide;
    else if (['/index.html', '/codex'].includes(clean)) redirect = '/';
    else if (['/en', '/en/codex'].includes(clean) && pathname !== '/en/') redirect = '/en/';
    else if (/^\/(en\/)?(rhythm|vigil|plan)$/.test(clean)) {
      redirect = clean.startsWith('/en/') ? '/en/' : '/';
    } else if (pathname !== clean && pathname !== '/en/') redirect = url.pathname.replace(/\/+$/, '');
    if (redirect) return send(301, mime['.txt'], 'Moved permanently', { location: redirect + campaignSuffix(url) });

    const noStore = { 'cache-control': 'private, no-store', 'cloudflare-cdn-cache-control': 'no-store' };
    const verifyHeaders = url.searchParams.has('_verify_release') ? noStore : {};
    const archiveMonth = archiveId(slug);
    if (topics.includes(slug) || (archiveMonth && archiveMonths().some(entry => entry.id === archiveMonth))) return send(200, mime['.html'], seo.renderTopic({
      origin, page:slug, locale:english ? 'en' : 'zh-CN', releaseId:release?.id,
    }), verifyHeaders);
    const page = pathname.match(/^\/(?:en\/)?(agy|claude)?$/);
    if (page) {
      return send(200, mime['.html'], seo.renderDocument({
        origin, tracker: page[1] || 'codex',
        locale: pathname.startsWith('/en/') ? 'en' : 'zh-CN', releaseId: release?.id,
      }), url.searchParams.has('_cv') ? noStore : verifyHeaders);
    }
    if (!path.extname(pathname)) {
      return send(404, mime['.html'], seo.notFoundDocument({ origin, pathname }), { 'x-robots-tag': 'noindex', ...verifyHeaders });
    }
    const file = path.resolve(publicDir, '.' + pathname);
    if (file.startsWith(publicDir + path.sep)) {
      try {
        const bytes = await fs.promises.readFile(file);
        // API editors can import the definition. Preserve the exact release
        // bytes and keep the live data endpoints same-origin.
        if (pathname === '/openapi.json') {
          return send(200, 'application/json; charset=utf-8', bytes, {
            'access-control-allow-origin': '*', 'x-robots-tag': 'noindex',
            'cache-control': 'public, max-age=300', ...verifyHeaders,
          });
        }
        return send(200, mime[path.extname(file)] || 'application/octet-stream', bytes,
          pathname.startsWith('/fonts/') ? { 'cache-control': 'public, max-age=31536000, immutable' } : {});
      } catch (err) {
        if (!['ENOENT', 'ENOTDIR', 'EISDIR'].includes(err.code)) throw err;
      }
    }
    return send(404, mime['.txt'], 'Not found', verifyHeaders);
  } catch (err) {
    if (!err.status) console.error(err);
    return json(err.status || 500, { error: err.status ? err.code || err.message : 'internal_error' });
  }
});

const portArg = process.argv.indexOf('--port');
server.listen(Number(portArg >= 0 ? process.argv[portArg + 1] : process.env.PORT || 4173), process.env.HOST, () => {
  console.log(`Reset Tracker running at http://localhost:${server.address().port}`);
});
