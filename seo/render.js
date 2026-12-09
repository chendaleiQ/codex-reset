'use strict';

const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {createHash} = require('node:crypto');
const {
  esc, jsonLd,
  voidTag = (name, attrs) => `<${name}${Object.entries(attrs).map(([k,v]) => ` ${k}="${esc(v)}"`).join('')}>`,
  tag = (name, attrs, body) => voidTag(name, attrs) + body + `</${name}>`,
  isoStamp = value => value ? new Date(value).toISOString() : null,
} = require('./html');
const {getTracker, TRACKER_IDS} = require('../lib/trackers');
const pleas = require('../lib/pleas');
const calendar = require('../public/js/history');
const postText = require('../public/js/post-text');

const {trackerTimeFormat, trackerMentionOptions} = require('../public/js/time-format');

function versionedAsset(url) {
  const version = createHash('sha256').update(readFileSync(join(__dirname, '../public', url))).digest('hex').slice(0, 16);
  return `${url}?v=${version}`;
}
const cursorScript = `<script defer src="${versionedAsset('/js/fluid-cursor.js')}"></script>`;
const scripts = ['time-format', 'history', 'post-text', 'page-refresh', 'app']
  .map(name => `<script defer src="${versionedAsset(`/js/${name}.js`)}"></script>`).concat(cursorScript).join('\n');
const stylesheet = versionedAsset('/css/style.css');

const languageNames = {'zh-CN': '简体中文', en: 'English'};
const locales = Object.keys(languageNames);
const trackersMeta = {
  codex: {name: 'Codex Resets', light: '#eef0ff', dark: '#161626', mask: '#5152ce'},
  agy: {name: 'AGY Resets', light: '#fff8e9', dark: '#211f19', mask: '#137454'},
};
const route = (id, locale) => (locale === 'en' ? '/en/' : '/') + (id === 'agy' ? 'agy' : '');
const brandDir = id => id === 'agy' ? '/agy' : '';
const feed = id => brandDir(id) + '/feed.xml';
const external = (url, label) => tag('a', {href:url, target:'_blank', rel:'noopener'}, esc(label));
const current = active => active ? ' aria-current="page"' : '';
const github = 'https://github.com/chendaleiQ/codex-reset';
const themeScript = '<script>document.documentElement.classList.add("js");try{var t=localStorage.getItem("resets-theme");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch{}</script>';
const themeColors = ({light, dark}) => `<meta name="theme-color" content="${light}" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="${dark}" media="(prefers-color-scheme: dark)">`;

const paths = {
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 6.5V12l4 2.5"/>',
  globe: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  x: '<path d="M4 3h4.3L20 21h-4.3zM19.4 3 13 10.5M4.6 21l6.5-7.6"/>',
  moon: '<path d="M20.5 13A8.5 8.5 0 0 1 11 3.5 8.5 8.5 0 1 0 20.5 13Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
  push: '<path d="M4 17c2-2 2-4 2-7a6 6 0 1 1 12 0c0 3 0 5 2 7zM10 21h4"/>',
  swap: '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
  reset: '<path d="M3 5v6h6m-6 0a9 9 0 1 1 1 6"/>',
  heart: '<path d="M12 21 3.7 13a5 5 0 1 1 8.3-5.5 5 5 0 1 1 8.3 5.5Z"/>',
};
function icon(name) {
  return `<svg class="ico ico-${name}" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths[name]}</svg>`;
}

function languages(id, locale, separator) {
  return locales.map(lang => `<a href="${route(id, lang)}" hreflang="${lang}" lang="${lang}"${current(locale === lang)}>${languageNames[lang]}</a>`).join(separator);
}

function languageMenu(id, t, locale) {
  return `<details class="lang-menu"><summary class="icon-btn" aria-label="${t('选择语言','Choose language')}">${icon('globe')}</summary><nav class="lang-pop" aria-label="${t('语言','Language')}">${languages(id,locale,'')}</nav></details>`;
}

function webManifest(id, locale) {
  const {name, light} = trackersMeta[id];
  return {
    id: route(id, 'zh-CN'), start_url: route(id, locale), scope: '/', lang: locale,
    name, short_name: name, display: 'standalone', background_color: light, theme_color: light,
    icons: [192, 512].map(size => ({
      src: `${brandDir(id)}/icon-${size}.png`, sizes: `${size}x${size}`, type: 'image/png', purpose: 'any maskable',
    })),
  };
}

function head({origin, id, locale, title, description}) {
  const url = origin + route(id, locale);
  const meta = trackersMeta[id];
  const assets = brandDir(id);
  return `<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${themeScript}
<title>${esc(title)}</title>
<meta name="application-name" content="${meta.name}">
<meta name="apple-mobile-web-app-title" content="${meta.name}">
<meta name="description" content="${esc(description)}">
<meta name="robots" content="index, follow, max-image-preview:large">
<meta name="google-site-verification" content="_vSYq_Jfd8ZiwFzUo5Rf5L4lDRx02HPa-CXh8U44Fj4">
${themeColors(meta)}
<link rel="canonical" href="${esc(url)}">
${[...locales, 'x-default'].map(lang => voidTag('link', {rel:'alternate', hreflang:lang, href:origin + route(id, lang)})).join('\n')}
<link rel="alternate" type="application/rss+xml" title="${meta.name}" href="${feed(id)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${meta.name}">
<meta property="og:locale" content="${locale === 'en' ? 'en_US' : 'zh_CN'}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${esc(origin)}${assets}/icon-512.png">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${esc(origin)}${assets}/icon-512.png">
${jsonLd({'@context':'https://schema.org', '@type':'WebSite', name:meta.name, url, description, inLanguage:locale})}
<link rel="icon" href="${assets}/favicon.ico" sizes="16x16 32x32"><link rel="icon" href="/icon-${id}.svg" type="image/svg+xml" sizes="any">
<link rel="apple-touch-icon" href="${assets}/apple-touch-icon.png">
<link rel="mask-icon" href="${assets}/safari-pinned-tab.svg" color="${meta.mask}">
<link rel="manifest" href="${locale === 'en' ? '/en' : ''}${assets}/site.webmanifest">
<link rel="preload" href="/fonts/baloo2.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${stylesheet}">
${scripts}`;
}

function timeFormatter(locale, now) {
  // Use explicit Pacific time until the browser can supply its local zone.
  const format = trackerTimeFormat(locale, 'pt', Number(now));
  return (at, rel = false, precision = 'minute', mention = null) => {
    if (!at || !Number.isFinite(Date.parse(at))) return '—';
    const options = mention ? trackerMentionOptions(mention) : {};
    if (rel) options.rel = '';
    if (precision === 'day') options.precision = 'day';
    const attrs = {datetime:at};
    for (const [key, value] of Object.entries(options)) attrs['data-' + key] = value;
    return tag('time', attrs, esc(format(at, options)));
  };
}

function history(data, locale, now, t) {
  const view = calendar.markup(data.resets, locale, now);
  const reset = t('重置','Reset'), empty = t('无重置','No reset');
  const pt = t('按美国太平洋时间划分日期。','Dates follow US Pacific time.');
  const local = t('按本地时间划分日期。','Dates follow your local time.');
  return `<section class="history" data-zone="${calendar.pacific}" data-today="${view.today}" aria-labelledby="history-title">
<div class="section-head"><h2 id="history-title">${t('重置历史','Reset history')}</h2><div class="section-sub legend"><span><i class="on"></i>${reset}</span><span><i></i>${empty}</span></div></div>
<div class="heat-card"><div class="heat-wrap" role="region" tabindex="0" aria-labelledby="history-title"><div class="heat-inner">
<div class="heat-months">${view.months}</div>
<div class="heat-body"><div class="heat-days">${t(['周一','周三','周五'], ['Mon','Wed','Fri']).map(d => `<span>${d}</span>`).join('')}</div>
<div class="heat">${view.cells}</div></div></div></div></div>
<p class="caption" data-local="${local}" data-pt="${pt}">${pt}</p></section>`;
}

function tagLabels(r, t) {
  const labels = {
    codex:'Codex', gemini:'Gemini', argon:'Argon', global:t('全员','Global'), paid:t('付费用户','Paid users'),
    model_launch:t('模型发布','Model launch'), product_release:t('产品发布','Product release'),
    load:t('高负载','High load'), incident:t('故障','Incident'), backlash:t('社区反馈','Community feedback'),
    rate_limit:t('速率限制','Rate limit'), weekly:t('每周配额','Weekly quota'),
  };
  const visible = k => k && k !== 'none' && k !== 'unspecified';
  const label = k => labels[k] || k;
  const models = r.models.filter(visible).map(k => k === 'all' ? t('所有模型','All models') : label(k));
  const plans = r.plans.filter(visible).map(k => k === 'all' ? t('所有人','Everyone') : label(k));
  const tags = (r.tags || []).filter(k => visible(k) && !r.models.includes(k)).map(label);
  return [models.join(' + '), ...tags, ...plans, ...[r.kind, r.trigger].filter(visible).map(label)].filter(Boolean);
}

function localizedPost(item, time, t) {
  const post = postText.format(item, t('zh-CN', 'en'), m => time(m.iso, false, m.precision, m));
  const originals = (post.originalText ? `<p class="orig-text">${esc(post.originalText)}</p>` : '')
    + (post.originalNote ? `<p class="orig-text"><b>${t('备注原文','Original note')}</b> ${esc(post.originalNote)}</p>` : '');
  return {
    text:esc(post.text), note:post.note ? `<p class="note-line">${esc(post.note)}</p>` : '',
    extra:post.extra.length ? `<p class="time-mentions" role="note"><span class="time-icon">${icon('clock')}</span><span class="time-values">${post.extra.join('\n')}</span></p>` : '',
    original:originals ? `<details class="orig-toggle"><summary>${t('查看原文','Show original')}</summary>${originals}</details>` : '',
  };
}

function announcements(data, time, t) {
  const more = t(`显示全部 ${data.resets.length} 次重置 ↓`, `Show all ${data.resets.length} resets ↓`);
  const roleNames = {echo:t('转述','echo'), promise:t('预告','promise'), follow_up:t('补充','follow-up')};
  return `<section class="log" aria-labelledby="log-title">
<div class="section-head"><h2 id="log-title">${t('重置公告','Reset announcements')}</h2><p class="section-sub">${t('每一条公告，都为历史留存','Every announcement, preserved for history')}</p></div>
<ol id="announcements" class="log-list collapsed" data-collapsible>${data.resets.map(r => {
    const tags = tagLabels(r, t), copy = localizedPost(r, time, t);
    const postedAt = r.posted_at || r.announced_at;
    return `<li class="reset" data-reset-at="${esc(r.reset_at || r.announced_at)}">${r.avatar ? `<img class="log-avatar" src="${esc(r.avatar)}" loading="lazy" width="44" height="44" alt="">` : `<span class="log-avatar letter" aria-hidden="true">${esc(r.author.replace(/^_+/, '').charAt(0).toUpperCase())}</span>`}
<div class="bubble"><div class="stamp"><span class="when">${time(postedAt, true)}</span><span class="abs">${time(postedAt)} · ${external(r.author_url, '@' + r.author)}</span></div>
<blockquote class="quote">${copy.text}</blockquote>
${copy.note}
${copy.extra}
${copy.original}
${tags.length ? `<div class="tags">${tags.map(label => `<span class="tag">${esc(label)}</span>`).join('')}</div>` : ''}
<p class="links">${external(r.url, t('在 X 上查看 →','View on X →'))}${r.sources.length ? ' · ' + t('另见：','See also: ') + r.sources.map(s => external(s.url, '@' + s.author) + ' (' + esc(roleNames[s.role] || t('补充','additional source')) + ')').join(', ') : ''}</p></div></li>`;
  }).join('\n')}</ol>
${data.resets.length === 0 ? `<p>${t('暂无已确认的重置公告。','No confirmed reset announcements yet.')}</p>` : ''}
${data.resets.length > 3 ? `<button class="more" type="button" data-role="show-all" aria-expanded="false" aria-controls="announcements" data-more="${more}" data-less="${t('收起 ↑','Show less ↑')}">${more}</button>` : ''}</section>`;
}

function watchCard({scheduled_reset, active_watch}, time, t) {
  const signal = scheduled_reset || active_watch;
  if (!signal) return '';
  const kind = scheduled_reset ? 'scheduled' : signal.level === 'strong' ? 'strong' : '';
  const at = signal.posted_at || signal.announced_at || signal.observed_at;
  const url = signal.url || signal.source?.url;
  const copy = localizedPost(signal, time, t);
  return `<aside class="watch-card${kind ? ' ' + kind : ''}"><h2>${scheduled_reset ? t('已预告重置','Reset announced') : t('重置观察','Reset watch')}</h2>
<p class="quote">${copy.text}</p>
${copy.note}
${copy.extra}
${copy.original}
<p class="links">${at ? time(at) : ''}${at && url ? ' · ' : ''}${url ? external(url, t('在 X 上查看 →','View on X →')) : ''}</p></aside>`;
}

function renderDocument({origin, tracker, locale, releaseId, now = Date.now()}) {
  const data = getTracker(tracker, {now});
  const t = (zh, en) => locale === 'en' ? en : zh;
  const agy = tracker === 'agy', person = agy ? 'Mohan' : 'Tibo', model = agy ? 'Gemini' : 'Codex';
  const author = agy ? '_mohansolo' : 'thsottiaux', profile = 'https://x.com/' + author;
  const name = trackersMeta[tracker].name, title = name + t(' · 配额重置追踪与历史',' · Quota Reset Tracker and History');
  const description = t(`追踪 ${model} 最近一次配额重置，查看重置间隔、历史日历和公开公告原帖。`, `Track the latest ${model} quota reset, intervals between resets, and the original public announcements.`);
  const time = timeFormatter(locale, now), {latest_reset: last, stats} = data;
  const plea = pleas.get(tracker, data.epochId, data.pleaMode), thanks = plea.mode === 'thanks';
  const pleaText = thanks ? t('谢谢重置','Thanks') : t('求重置','Beg for a reset');
  const pleaLabel = thanks ? t('谢谢重置次数：{count}', 'Thanks: {count}') : t('求重置次数：{count}', 'Reset requests: {count}');
  const count = new Intl.NumberFormat(locale).format(plea.count);
  const authorLink = external(profile, '@' + author);
  const pt = t('美国太平洋时间','Pacific time'), local = t('本地时间','Local time');
  const push = t('浏览器通知','Browser alerts'), rss = t('RSS 订阅','RSS feed'), api = '/api/v1/status?tracker=' + tracker;
  const day = n => n == null ? '—' : n + t('天', n === 1 ? ' day' : ' days');
  const attribution = external('https://agyresets.com/', 'AGY Resets');
  return `<!doctype html>
<html lang="${locale}" data-tracker="${tracker}" data-status="${esc(data.content_version)}" data-latest-id="${esc(last?.id)}" data-release="${esc(releaseId)}">
<head>${head({origin, id:tracker, locale, title, description})}</head>
<body><main><header class="masthead">
<a class="brand" href="${route(tracker, locale)}"><img class="brand-mark" src="/icon-${tracker}.svg" width="48" height="48" alt=""><h1>${name}</h1></a>
<div class="masthead-side"><nav class="tracker-switch" aria-label="${t('选择追踪器','Select tracker')}">${TRACKER_IDS.map(id => `<a href="${route(id,locale)}"${current(id === tracker)}><img class="sw-ico" src="/icon-${id}.svg" width="16" height="16" alt=""><span>${id === 'codex' ? 'Codex' : 'AGY'}</span></a>`).join('')}</nav>
<div class="masthead-icons">${languageMenu(tracker,t,locale)}
<a class="icon-btn" href="${profile}" target="_blank" rel="noopener" aria-label="${t('在 X 上关注','Follow on X')} @${author}">${icon('x')}</a>
<button class="icon-btn" type="button" data-role="theme" aria-label="${t('切换主题','Toggle theme')}">${icon('moon')}${icon('sun')}</button></div></div></header>
<p class="explainer">${t(`我们替你盯着 ${authorLink}${agy ? ' 和 Antigravity 团队' : ''} 的 ${model} 配额重置公告。`, `We watch ${authorLink}${agy ? ' and the Antigravity team' : ''} for ${model} quota reset announcements.`)}</p>
<div class="toolbar"><div><div class="actions">
<button class="action push" type="button" data-role="push" aria-label="${push}" aria-pressed="false" aria-describedby="push-hint" data-hint-on="${t('通知已开启，保持此页面打开即可收到提醒。','Alerts are on while this page is open.')}" data-hint-off="${t('通知已关闭。','Alerts are off.')}" data-hint-blocked="${t('请在浏览器设置中允许通知。','Allow notifications in your browser settings.')}" data-hint-unsupported="${t('当前浏览器不支持通知。','This browser does not support notifications.')}">${icon('push')}<span class="lbl">${push}</span></button>
</div>
<p class="hint" id="push-hint" data-role="push-hint" role="status"></p></div>
<div class="seg" role="group" aria-label="${t('显示时区','Display time zone')}"><button type="button" data-time-mode="pt" aria-pressed="true">${pt}</button><button type="button" data-time-mode="local" aria-pressed="false">${local}</button></div>
<button class="time-switch" type="button" data-role="time-switch" data-pt="${pt}" data-local="${local}"><span>${pt}</span>${icon('swap')}</button></div>
<section class="hero-card" aria-labelledby="hero-label"><p class="hero-label" id="hero-label">${t(`最近一次 ${model} 配额重置`, `Latest ${model} quota reset`)}</p>
<div class="hero-figure">${last ? time(stats.last_reset_at,true) : '—'}</div>
<p class="hero-sub">${last ? time(stats.last_reset_at) : t('等待首次同步','Awaiting first sync')}</p>
<button class="plea" type="button" data-role="beg" data-tracker="${tracker}" data-mode="${plea.mode}" data-label="${esc(pleaLabel)}" title="${esc(pleaLabel.replace('{count}', count))}"${plea.writable ? '' : ' disabled'}>${icon(thanks ? 'heart' : 'reset')}${pleaText} <span class="plea-count" data-role="beg-count" data-count="${plea.count}">${esc(count)}</span></button></section>
${watchCard(data,time,t)}
<dl class="stat-row">${[[t('重置次数','Total resets'),stats.total],[t('平均间隔','Avg interval'),day(stats.avg_interval_days)],[t('最长等待','Longest wait'),day(stats.longest_gap_days)]].map(([k,v]) => `<div class="stat"><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
${history(data,locale,now,t)}
${announcements(data,time,t)}
<footer><nav class="footer-langs" aria-label="${t('页面语言','Page language')}">${languages(tracker,locale,' | ')}</nav>
<p>${agy ? t(`数据同步自 ${attribution} 公开接口，由其梳理自 Antigravity 团队 X 原帖，与 Google 无关。`, `Data from the ${attribution} public API, compiled from the Antigravity team’s original X posts. Unaffiliated with Google.`) : t('数据来自公开 X 原帖（@thsottiaux），自持台账维护，与 OpenAI 无关。','Our ledger records public X posts by @thsottiaux. Unaffiliated with OpenAI.')}</p>
<p><a href="${api}">API</a> · <a href="${feed(tracker)}">${rss}</a> · ${external(github,'GitHub')}</p>
<p>${t('更新于','Updated')} ${time(data.updated_at)}</p></footer></main></body></html>`;
}

function notFoundDocument({pathname}) {
  const en = pathname.startsWith('/en/');
  const t = (zh, english) => en ? english : zh;
  return `<!doctype html><html lang="${en ? 'en' : 'zh-CN'}" data-tracker="codex"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${themeScript}${themeColors(trackersMeta.codex)}<title>404 · Reset Tracker</title><meta name="robots" content="noindex"><link rel="stylesheet" href="${stylesheet}">${cursorScript}</head>
<body><main><header class="masthead"><div class="masthead-side"><div class="masthead-icons">${languageMenu('codex',t)}</div></div></header>
<section class="plain"><h1>404 · ${en ? 'Page not found' : '页面不存在'}</h1><p>${en ? 'Choose a tracker to see the latest reset.' : '选择一个追踪器，查看最近一次配额重置。'}</p><nav><a href="/">Codex Resets</a> · <a href="/agy">AGY Resets</a></nav></section></main></body></html>`;
}

const robotsTxt = origin => `User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: ${origin}/sitemap.xml\n`;
function sitemapXml(origin) {
  const urls = TRACKER_IDS.flatMap(id => {
    const updated = isoStamp(getTracker(id).updated_at);
    return locales.map(locale => `<url><loc>${esc(origin + route(id,locale))}</loc>${updated ? `<lastmod>${updated}</lastmod>` : ''}</url>`);
  });
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>`;
}
function llmsTxt(origin) {
  return `# Reset Tracker\n\n> Public quota reset announcements and history for Codex and Antigravity.\n\n` +
    TRACKER_IDS.map(id => `## ${trackersMeta[id].name}\n- [Tracker](${origin + route(id,'en')})\n- [Status](${origin}/api/v1/status?tracker=${id})\n- [Announcements](${origin}/api/v1/resets?tracker=${id})\n- [RSS](${origin + feed(id)})`).join('\n\n') + '\n';
}
function rssXml({origin, tracker}) {
  const data = getTracker(tracker);
  const {name} = trackersMeta[tracker];
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>${name}</title><link>${esc(origin + route(tracker,'en'))}</link><description>Quota reset announcements for ${name}.</description><atom:link href="${esc(origin + feed(tracker))}" rel="self" type="application/rss+xml"/>
${data.updated_at ? `<lastBuildDate>${new Date(data.updated_at).toUTCString()}</lastBuildDate>` : ''}
${data.resets.slice(0, 20).map(r => {
    const postedAt = r.posted_at || r.announced_at;
    return `<item><title>${esc(name)} · ${esc(postedAt.slice(0,10))}</title><link>${esc(r.url)}</link><guid>${esc(r.url)}</guid><pubDate>${new Date(postedAt).toUTCString()}</pubDate><description>${esc(r.text)}</description></item>`;
  }).join('\n')}</channel></rss>`;
}
module.exports = {renderDocument, notFoundDocument, robotsTxt, sitemapXml, llmsTxt, rssXml, webManifest};
