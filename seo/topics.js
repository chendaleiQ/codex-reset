'use strict';
const {codexTimelinePayload} = require('../lib/trackers');
const {esc} = require('./html');
const guides = require('./guides.json');

const timeline = 'timeline';
const about = 'about';
// Editorial guides restored from the pre-v2 site (seo/articles.js in git
// history). Their URLs were indexed before the Dec 2026 rewrite dropped
// them behind redirects to the homepage.
const guideSlugs = [
  'codex-reset', 'codex-5-hour-limit', 'codex-banked-reset', 'codex-quota-run-out',
  'codex-reset-alert', 'codex-usage-limit-today', 'codex-weekly-limit', 'codex-http-429',
  'codex-reset-time', 'codex-reset-announcement', 'codex-reset-faq',
];
const guide = 'guide/codex-5-hour-limit';
const topics = [timeline, about, ...guideSlugs.map(slug => 'guide/' + slug)];

function beijingMonth(at) {
  const parts = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit'})
    .formatToParts(new Date(at));
  const year = parts.find(part => part.type === 'year')?.value;
  const month = parts.find(part => part.type === 'month')?.value;
  return year && month ? `${year}-${month}` : null;
}

// Months that actually have ledger events, newest first. Archive URLs for
// months without events answer 404 instead of an empty page.
function archiveMonths() {
  const byMonth = new Map();
  for (const event of codexTimelinePayload().events) {
    const month = beijingMonth(event.at);
    if (!month) continue;
    if (!byMonth.has(month)) byMonth.set(month, []);
    byMonth.get(month).push(event);
  }
  const day = at => new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date(at));
  return [...byMonth.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([id, events]) => {
      const ordered = events.slice().sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
      return {id, events: ordered, lastmod: day(ordered[0].at)};
    });
}
const archiveId = slug => /^archive\/(\d{4}-\d{2})$/.test(slug) ? slug.slice('archive/'.length) : null;

function eventRow(event, locale, t) {
  const clock = new Intl.DateTimeFormat(locale, {timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short'});
  const kind = event.kind === 'banked' ? t('备用额度', 'Banked grant') : t('全局重置', 'Global reset');
  const state = event.state === 'confirmed' ? t('已确认', 'Confirmed') : t('已公告，待确认', 'Announced, pending confirmation');
  const quote = locale === 'en' ? event.quote_en || event.quote : event.quote_zh || event.quote;
  const sourceUrl = event.quote_source_url || event.source_url;
  const source = /^https?:\/\//i.test(sourceUrl) ? ' · <a href="' + esc(sourceUrl) + '">' + t('来源', 'Source') + '</a>' : '';
  return `<li><time datetime="${esc(event.at)}">${esc(clock.format(new Date(event.at)))}</time> · ${kind} · ${state}<p>${esc(quote)}${source}</p></li>`;
}

function archiveContent(month, locale, url) {
  const en = locale === 'en';
  const t = (zh, english) => en ? english : zh;
  const months = archiveMonths();
  const index = months.findIndex(entry => entry.id === month);
  const entry = months[index];
  const [year, mm] = month.split('-');
  const monthName = new Intl.DateTimeFormat(locale, {month: 'long'}).format(new Date(Date.UTC(+year, +mm - 1, 1)));
  const title = en ? `Codex resets in ${monthName} ${year}` : `${year}年${+mm}月 Codex 重置记录`;
  const description = en
    ? `OpenAI Codex quota reset announcements recorded in ${monthName} ${year} (Beijing time): ${entry.events.length} event${entry.events.length === 1 ? '' : 's'}, with type, confirmation status and source links.`
    : `按北京时间查看 ${year}年${+mm}月 Codex 额度重置记录：共 ${entry.events.length} 条公告，含类型、确认状态和来源链接。`;
  const clockLocale = locale;
  const rows = entry.events.map(event => eventRow(event, clockLocale, t)).join('');
  const nav = [months[index - 1], months[index + 1]].filter(Boolean)
    .map(other => `<a href="/${en ? 'en/' : ''}archive/${other.id}">${other.id}</a>`).join(' · ');
  const body = `<p>${t('时间均为北京时间（UTC+8）。已确认的重置优先展示生效或观测时间，其他事件使用台账记录时间。备用额度单独标记。完整历史见时间线。', 'All times are Beijing time (UTC+8). Confirmed resets use the effective or observed time when available. Banked grants are labeled separately. See the full timeline for every month.')}</p>`
    + `<ol>${rows}</ol>`
    + (nav ? `<p>${t('其他月份', 'Other months')}: ${nav}</p>` : '');
  return {title, description, heading: title, body,
    graph: [{'@type': 'CollectionPage', name: title, url, description, inLanguage: locale}]};
}

function aboutContent(locale, url) {
  const en = locale === 'en';
  const t = (zh, english) => en ? english : zh;
  const title = t('关于本站 — 数据来源、统计方法与局限', 'About — Sources, Method and Limitations');
  const description = t('Reset Tracker 的数据来源、统计口径与局限：Codex 公告来自 @thsottiaux 的公开 X 原帖，AGY 与 Claude 数据来自公开接口；本站不读取个人账号配额，与 OpenAI、Anthropic、Google 无隶属关系。', 'How Reset Tracker works: Codex announcements come from @thsottiaux on X, AGY and Claude data from public APIs. The site never reads personal account quota and is unaffiliated with OpenAI, Anthropic or Google.');
  const faq = [
    [t('本站的数据从哪里来？', 'Where does the data come from?'),
      t('Codex 追踪 @thsottiaux 在 X 上公开的公告；Antigravity（Gemini）数据同步自 agyresets.com 公开接口，Claude Code 数据来自 claude-resets.com 公开 API。每条记录都保留原帖链接，可以回去核对。', 'Codex announcements are @thsottiaux’s public X posts. Antigravity (Gemini) data syncs from the agyresets.com public API and Claude Code data from the claude-resets.com public API. Every record links back to its original post.')],
    [t('平均间隔是怎么算的？', 'How is the average interval calculated?'),
      t('只统计已确认的重置，相邻两次重置的实际间隔取平均和中位数；不足六小时的同一波公告合并计为一次。预告和备用额度单列，不混入间隔统计。', 'Only confirmed resets count. The average and median use the actual gaps between consecutive resets, and announcements within six hours merge into a single wave. Teasers and banked grants are listed separately.')],
    [t('本站能查到我个人账号的剩余额度吗？', 'Can this site see my personal quota?'),
      t('不能。本站只记录公开公告，不读取任何个人账号的配额、窗口或余额。个人的 5 小时窗口请在账号的「设置 → 用量」或 CLI 的 /usage 里查看。', 'No. The site records public announcements only and never reads any personal account’s quota, window or balance. Check your personal five-hour window in your account’s Settings → Usage or the CLI /usage command.')],
  ];
  const body = `<p>${esc(description)}</p>`
    + `<h2>${t('数据来源', 'Data sources')}</h2>`
    + `<p>${t('Codex 公告来自 @thsottiaux 在 X 上的公开原帖（<a href="https://x.com/thsottiaux">@thsottiaux</a>）。Antigravity 团队的 Gemini 公告由 <a href="https://agyresets.com/">AGY Resets</a> 公开接口同步，Claude Code 公告来自 <a href="https://claude-resets.com/">Claude Resets</a> 公开 API。三个追踪器各自独立采集、校验和保存台账。', 'Codex announcements come from @thsottiaux’s public posts on X (<a href="https://x.com/thsottiaux">@thsottiaux</a>). Antigravity team announcements sync from the <a href="https://agyresets.com/">AGY Resets</a> public API, and Claude Code announcements from the <a href="https://claude-resets.com/">Claude Resets</a> public API. Each tracker collects, validates and stores its own ledger.')}</p>`
    + `<h2>${t('统计方法', 'Method')}</h2>`
    + `<p>${t('间隔统计只使用已确认的重置：平均数和中位数取相邻重置的实际间隔，不足六小时内的同一波公告合并为一次；“最长等待”还会计入尚未结束的本轮等待。日期热图默认按访客设备本地时区划分日期，切换到美国太平洋时间会重新计算每天的次数。个人 5 小时限额按账号单独计算，不属于本站统计范围。', 'Interval statistics use confirmed resets only: the mean and median come from the actual gaps between consecutive resets, and announcements within six hours merge into one wave. “Longest wait” also counts the current unfinished wait. The date heatmap buckets days in the visitor’s local time zone by default; switching to US Pacific time recomputes daily counts. Personal five-hour windows run per account and are outside these statistics.')}</p>`
    + `<h2>${t('局限', 'Limitations')}</h2>`
    + `<p>${t('本站只能记录公开渠道出现过的公告：未公开宣布的重置、只对部分用户生效的调整可能不在台账里。公告的译文由采集流程生成，原文始终可展开核对。本站与 OpenAI、Anthropic 和 Google 均无隶属关系，不读取个人账号配额。', 'The site can only record announcements that surfaced in public channels: unannounced resets or adjustments affecting only some users may be missing. Translations are generated during collection; the original text is always shown for checking. The site is unaffiliated with OpenAI, Anthropic and Google, and never reads personal account quota.')}</p>`
    + '<h2>' + t('常见问题', 'Frequently asked questions') + '</h2>' + faq.map(([q, a]) => `<h3>${esc(q)}</h3><p>${esc(a)}</p>`).join('');
  return {title, description, heading: title, body,
    graph: [{'@type': 'Article', headline: title, description, url, inLanguage: locale},
      {'@type': 'FAQPage', mainEntity: faq.map(([name, text]) => ({'@type': 'Question', name, acceptedAnswer: {'@type': 'Answer', text}}))}]};
}

function guideContent(slug, locale, url) {
  const en = locale === 'en';
  const t = (zh, english) => en ? english : zh;
  const article = guides[slug]?.[en ? 'en' : 'zh'];
  if (!article) return null;
  const sections = article.sections.map(section =>
    `<h2>${esc(section.h2)}</h2>`
    + (section.paragraphs || []).map(paragraph => `<p>${esc(paragraph)}</p>`).join('')
    + (section.list?.length ? `<ul>${section.list.map(item => `<li>${esc(item)}</li>`).join('')}</ul>` : '')
  ).join('');
  const faq = article.faq || [];
  const sources = (article.sources || []).filter(source => source.label && /^https?:\/\//i.test(source.url))
    .map(source => `<a href="${esc(source.url)}">${esc(source.label)}</a>`).join(' · ');
  const related = (article.related || []).filter(name => guideSlugs.includes(name))
    .map(name => `<a href="${en ? '/en' : ''}/guide/${name}">${esc(guides[name][en ? 'en' : 'zh'].title)}</a>`).join(' · ');
  const body = `<p>${esc(article.lead)}</p>${sections}`
    + (faq.length ? '<h2>' + t('常见问题', 'Frequently asked questions') + '</h2>' + faq.map(item => `<h3>${esc(item.q)}</h3><p>${esc(item.a)}</p>`).join('') : '')
    + (sources ? `<p>${t('来源', 'Sources')}: ${sources}</p>` : '')
    + (related ? `<p>${t('相关指南', 'Related guides')}: ${related}</p>` : '');
  return {title: article.title, description: article.description, heading: article.h1 || article.title, body,
    graph: [{'@type': 'Article', headline: article.title, description: article.description, url, inLanguage: locale},
      ...(faq.length ? [{'@type': 'FAQPage', mainEntity: faq.map(item => ({'@type': 'Question', name: item.q, acceptedAnswer: {'@type': 'Answer', text: item.a}}))}] : [])]};
}

function topicContent(id, locale, url) {
  const en = locale === 'en';
  const t = (zh, english) => en ? english : zh;
  const month = archiveId(id);
  if (month) return archiveContent(month, locale, url);
  if (id === about) return aboutContent(locale, url);
  if (id.startsWith('guide/')) return guideContent(id.slice('guide/'.length), locale, url);
  // Timeline (id === timeline)
  const title = t('Codex 额度重置记录 · 完整历史时间线', 'OpenAI Codex Reset Log · Quota Reset History');
  const description = t('按北京时间倒序查看 OpenAI Codex 额度重置记录。每条记录列出台账时间、全局重置或备用额度类型、生效状态和台账中的来源。', 'Browse the full OpenAI Codex quota reset history in Beijing time, with announcement excerpts, event status and original sources for resets and banked grants.');
  const events = codexTimelinePayload().events.slice().reverse();
  const rows = events.map(event => eventRow(event, locale, t)).join('');
  const monthLinks = archiveMonths()
    .map(entry => `<a href="${en ? '/en' : ''}/archive/${entry.id}">${entry.id}</a>`).join(' · ');
  return {title, description, heading: title,
    body: `<p>${t('时间均为北京时间（UTC+8）。已确认的重置优先展示生效或观测时间，其他事件使用台账记录时间。备用额度单独标记。', 'Dates use Beijing time (UTC+8). Confirmed resets use the effective or observed time when available. Other entries use their recorded time. Banked grants are labeled separately.')}</p><ol>${rows}</ol><p>${t('按月查看', 'Browse by month')}: ${monthLinks}</p>`,
    graph: [{'@type': 'CollectionPage', name: title, url, description, inLanguage: locale},
      {'@type': 'Dataset', name: title, url, description, inLanguage: locale, distribution: {'@type': 'DataDownload', encodingFormat: 'application/json', contentUrl: new URL('/api/timeline', url).href}}]};
}
module.exports = {topics, timeline, guide, guideSlugs, about, archiveId, archiveMonths, topicContent};
