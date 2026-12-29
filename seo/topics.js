'use strict';
const {codexTimelinePayload, getTracker, TRACKER_IDS} = require('../lib/trackers');
const {esc} = require('./html');
const {confirmedReset, codexTimeBasis, crossesBeijingDay} = require('../lib/post-time');
const guides = require('./guides.json');

const {deadlines, deadlineContent} = require('./reset-deadlines');
const notebook = 'https://gist.github.com/chendaleiQ/6a8453f5c3bf41e51458f9e765634d3a';
const revision = notebook + '/14a4ef95f8f1aea3d7470635342eff088b719b78';
const timeline = 'timeline';
const timeZones = 'time-zones';
const about = 'about';
const status = 'status';
const editorialDate = '2026-12-24';
// Editorial revisions stay independent of the collector's heartbeat.
const revised = new Set(['codex', timeline, timeZones, deadlines, about, status, 'archive', 'guide/codex-reset-probability',
  ...Object.keys(guides).map(slug => 'guide/' + slug)]);
// Related tools for guides on public announcements.
const guideLinks = {
  'codex-reset': timeline,
  'codex-5-hour-limit': 'guide/codex-weekly-limit',
  'codex-banked-reset': timeline,
  'codex-quota-run-out': 'guide/codex-usage-limit-today',
  'codex-reset-alert': 'codex',
  'codex-reset-announcement': timeline,
  'codex-reset-time': timeline,
  'codex-reset-faq': timeline,
  'reset-api': timeline,
};
function copyDate(page) {
  return revised.has(page) ? '2026-12-29' : editorialDate;
}
// Editorial guides restored from the pre-v2 site (seo/articles.js in git
// history). Their URLs were indexed before the Dec 2026 rewrite dropped
// them behind redirects to the homepage.
const guideSlugs = [
  'codex-reset', 'codex-5-hour-limit', 'codex-banked-reset', 'codex-quota-run-out',
  'codex-reset-alert', 'codex-usage-limit-today', 'codex-weekly-limit', 'codex-http-429',
  'codex-reset-time', 'codex-reset-announcement', 'codex-reset-faq', 'reset-api',
];
const guide = 'guide/codex-5-hour-limit';
// Hand-written guides whose bodies are computed from live ledgers, so they
// cannot live in the static guides.json collection above.
const extraGuides = [
  {id: 'guide/codex-reset-probability', zhTitle: '重置概率怎么看？24 小时与 48 小时历史频率', enTitle: 'Reset Probability: 24h and 48h Historical Frequency'},
  {id: 'guide/agy-gemini-reset', tracker: 'agy', zhTitle: 'Antigravity Gemini 配额重置怎么看？记录与间隔说明', enTitle: 'Antigravity Gemini Quota Resets: History and Intervals Explained'},
  {id: 'guide/claude-code-reset', tracker: 'claude', zhTitle: 'Claude Code 配额重置怎么看？备用额度与限额调整', enTitle: 'Claude Code Quota Resets: Banked Grants and Limit Changes Explained'},
];
const topics = [timeline, timeZones, deadlines, about, status, ...guideSlugs.map(slug => 'guide/' + slug), ...extraGuides.map(guideEntry => guideEntry.id)];

function beijingMonth(at) {
  const parts = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit'})
    .formatToParts(new Date(at));
  const year = parts.find(part => part.type === 'year')?.value;
  const month = parts.find(part => part.type === 'month')?.value;
  return year && month ? `${year}-${month}` : null;
}

// Months that actually have ledger events, newest first. Archive URLs for
// months without events answer 404 instead of an empty page.
function archiveMonths(events = codexTimelinePayload().events) {
  const byMonth = new Map();
  for (const event of events) {
    const month = beijingMonth(event.at);
    if (!month) continue;
    if (!byMonth.has(month)) byMonth.set(month, []);
    byMonth.get(month).push(event);
  }
  const day = at => new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date(at));
  const revision = copyDate('archive');
  return [...byMonth.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([id, events]) => {
      const ordered = events.slice().sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
      const last = day(ordered[0].at);
      return {id, events: ordered, lastmod: last > revision ? last : revision};
    });
}
const archiveId = slug => /^archive\/(\d{4}-\d{2})$/.test(slug) ? slug.slice('archive/'.length) : null;

function timeBasis(event, t) {
  const basis = codexTimeBasis(event);
  return basis === 'effective' ? t('生效', 'Effective')
    : basis === 'observed' ? t('观测', 'Observed') : t('记录', 'Recorded');
}
function utcMinute(at) {
  return new Date(at).toISOString().slice(0,16).replace('T', ' ');
}
function eventRow(event, locale, t) {
  const basis = timeBasis(event, t);
  const kind = event.kind === 'banked' ? t('备用额度', 'Banked grant') : t('全局重置', 'Global reset');
  const state = event.state === 'confirmed' ? t('已确认', 'Confirmed') : t('已公告，待确认', 'Announced, pending confirmation');
  const quote = locale === 'en' ? event.quote_en || event.quote : event.quote_zh || event.quote;
  const sourceUrl = event.quote_source_url || event.source_url;
  const source = /^https?:\/\//i.test(sourceUrl) ? ' · <a href="' + esc(sourceUrl) + '">' + t('来源', 'Source') + '</a>' : '';
  const posted = event.announced_at && Date.parse(event.at) !== Date.parse(event.announced_at)
    ? ` · ${t('公告', 'Announced')} ${esc(beijingTime(event.announced_at, locale))} (UTC+8)` : '';
  return `<li id="event-${esc(event.id)}"><strong>${kind} · ${state}</strong><br>${basis} <time datetime="${esc(event.at)}">${esc(beijingTime(event.at, locale))}</time> (UTC+8) · ${utcMinute(event.at)} UTC${posted}<p>${esc(quote)}${source}</p></li>`;
}

function resetAnswer(event, at, locale, t) {
  const stamp = beijingTime(at, locale);
  const when = t(`北京时间 ${stamp}`, `${stamp} (UTC+8)`);
  if (event.effective_at) return t(`最新确认的 OpenAI Codex 全局重置生效时间为${when}。`,
    `The latest confirmed OpenAI Codex global reset took effect on ${when}.`);
  if (event.observed_at) return t(`最新确认的 OpenAI Codex 全局重置观测时间为${when}，实际生效可能更早。`,
    `The latest confirmed OpenAI Codex global reset was observed on ${when}. It may have taken effect earlier.`);
  return t(`最新确认的 OpenAI Codex 全局重置记录时间为${when}，确切生效时间未知。`,
    `The latest confirmed OpenAI Codex global reset was recorded on ${when}. The exact reset time is unknown.`);
}

// Use the same ledger snapshot as the rows below. A grant may be newer than
// the last reset and an announced reset may still be pending.
function latestEvents(events, updatedAt, locale, t) {
  const reset = events.find(confirmedReset);
  const latest = [
    [t('已确认的全局重置', 'Confirmed global reset'), reset],
    [t('备用重置发放记录', 'Banked reset record'), events.find(e => e.kind === 'banked' && e.state === 'confirmed')],
    [t('待确认的重置公告', 'Pending reset announcement'), events.find(e => e.kind === 'reset' && !confirmedReset(e))],
  ];
  const citations = new Set();
  const rows = latest.filter(([, e]) => e).map(([label, event]) => {
    const ref = '#event-' + encodeURIComponent(event.id);
    const url = event.quote_source_url || event.source_url;
    const source = /^https?:\/\//i.test(url);
    if (source) citations.add(url);
    const link = source ? ` · <a href="${esc(url)}">${t('原帖', 'Post')}</a>` : '';
    return `<tr><td><a href="${esc(ref)}">${label}</a>${link}</td><td>${timeBasis(event,t)}</td><td>${esc(beijingTime(event.at,locale))}</td><td>${utcMinute(event.at)}</td></tr>`;
  });
  const answer = reset ? resetAnswer(reset, reset.at, locale, t)
    : t('本站尚未收录已确认的 Codex 全局重置，无法据此判断账号是否已恢复。', 'No confirmed Codex global reset is on file. Your account may still have refreshed.');
  const sync = updatedAt ? t(`台账同步于北京时间 ${beijingTime(updatedAt,locale)}。`, `Ledger synced at ${utcMinute(updatedAt)} UTC.`) : '';
  const usage = '<a href="https://chatgpt.com/codex/settings/usage">' + t('个人用量页', 'your Usage page') + '</a>';
  const body = `<h2 id="latest">${t('Codex 上次全局重置是什么时候？', 'When was the last Codex global reset?')}</h2>`
    + `<p>${esc(answer)} ${esc(sync)}</p>`
    + (rows.length ? `<div class="table-wrap" tabindex="0"><table><thead><tr><th>${t('各类最新记录', 'Latest by type')}</th><th>${t('时间依据', 'Time basis')}</th><th>${t('北京时间', 'Beijing')} (UTC+8)</th><th>UTC</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>` : '')
    + `<p>${t(`备用重置需另行兑换，预告仍待确认。活动只覆盖指定账号和限额。登录${usage}，查看各项限额的恢复时间。`, `Banked resets require redemption. Announcements alone do not confirm a reset. Eligibility varies. Sign in to ${usage} to check when each limit refreshes.`)} <a href="${locale === 'en' ? '/en' : ''}/guide/codex-reset">${t('如何区分三种重置？','How the three types of reset work')}</a></p>`;
  return {body, citations: [...citations]};
}

function dateCoverage(events) {
  const resets = events.filter(confirmedReset);
  const paired = [], changed = [];
  for (const event of resets) {
    const cross = crossesBeijingDay(event);
    if (cross !== null) paired.push(event);
    if (cross) changed.push(event);
  }
  return {resets, paired, changed};
}

const observationSite = 'codex-reset.com';
function codexSources(t, linked = false) {
  const source = linked ? `<a href="https://${observationSite}/api/timeline">${observationSite}</a>` : observationSite;
  return t(`Codex 公告见 @thsottiaux 的 X 原帖，观测时间同步自 ${source} 的公开时间线。本站是非官方项目，整理记录并比较各时区的日期，不实测个人额度。`,
    `Codex announcements come from @thsottiaux on X. We sync observation times from the public timeline at ${source}. This unofficial project organizes records and compares dates across time zones. We do not measure personal quotas.`);
}

// Keep the quoted result and both files pinned to the same revision, independent of the live ledger.
function timeZoneSnapshot(t) {
  const csv = `<a href="${revision}#file-codex-reset-2026-12-29-csv">${t('固定版 CSV', 'snapshot CSV')}</a>`;
  const code = `<a href="${revision}#file-codex-timezones-ipynb">${t('复算笔记本', 'notebook')}</a>`;
  return `<h2 id="snapshot-2026-12-29">${t('引用固定样本', 'Cite the fixed sample')}</h2>`
    + `<p>${t('CodexReset 2026-12-29（北京时间）快照中，11 条已确认的全局重置记录同时有公告和观测时间，其中按北京时间有 6 条跨日，按纽约时间有 4 条跨日。',
      'Of the 11 confirmed global reset records with both timestamps in the CodexReset snapshot dated 2026-12-29 (Beijing time), announcement and observation dates differed for 6 records in Beijing and 4 in New York.')}</p>`
    + `<p>${t(`将${csv}另存为 <code>timeline.csv</code>，与${code}放在同一目录后运行。`,
      `Save the ${csv} as <code>timeline.csv</code> next to the ${code}, then run all cells.`)}</p>`
    + `<p>${t('第二版根据原帖修正 r058、r059 和 r060 的公告时间。首版误用了观测时间。','Revision 2 restores post times for r058, r059 and r060. The first export used observation times in both fields.')}</p>`
    + `<p>${codexSources(t, true)}</p>`;
}

// Compare the same pairs everywhere. Civil dates use historical offsets, including DST.
function timeZoneContent(locale, url, t) {
  const {events, updated_at} = codexTimelinePayload();
  const {resets, paired, changed} = dateCoverage(events);
  const path = locale === 'en' ? '/en/timeline' : '/timeline';
  const title = t('Codex 重置公告和观测会跨日吗？五个时区对照', 'Codex reset dates across five time zones');
  const n = paired.length;
  const description = n ? t(
    `按北京时间，${n} 条同时有公告与观测时间的已确认 Codex 全局重置记录中，${changed.length} 条跨日。`,
    `In Beijing (UTC+8), ${changed.length} of ${n} confirmed Codex global reset records with both timestamps had different announcement and observation dates.`)
    : t('暂无同时有公告与观测时间的已确认 Codex 全局重置记录。', 'No confirmed Codex global reset record has both an announcement and an observation time.');
  const csvUrl = new URL('/timeline.csv', url).href;
  const lead = `<a href="/timeline.csv" download="codex-reset-timeline.csv">${t('下载最新 CSV', 'Download live CSV')} · ${esc(csvUrl)}</a> · <code>cross_day_beijing</code> `
    + t('为 1 表示跨日，0 表示同日，空白表示不符合条件或缺少时间。', 'is 1 for different dates, 0 for the same date and blank for ineligible or incomplete records.');
  const crossing = zone => {
    const date = new Intl.DateTimeFormat('en-CA', {timeZone:zone, year:'numeric', month:'2-digit', day:'2-digit'});
    return paired.filter(e => date.format(new Date(e.announced_at)) !== date.format(new Date(e.observed_at)));
  };
  const utc = crossing('UTC');
  const zones = [
    ['UTC', utc], [t('北京', 'Beijing') + ' (UTC+8)', changed],
    [t('印度', 'India') + ' (UTC+5:30)', crossing('Asia/Kolkata')],
    [t('纽约', 'New York'), crossing('America/New_York')],
    [t('洛杉矶', 'Los Angeles'), crossing('America/Los_Angeles')],
  ];
  const table = n ? `<div class="table-wrap"><table><thead><tr><th>${t('时区', 'Time zone')}</th><th>${t('跨日 / 样本', 'Different dates / total')}</th></tr></thead><tbody>`
    + zones.map(([label, rows]) => `<tr><td>${label}</td><td>${rows.length} / ${n}</td></tr>`).join('') + '</tbody></table></div>' : '';
  // Equal totals can hide opposite date changes. Show one source in each direction when available.
  const examples = [utc.find(e => !changed.includes(e)), changed.find(e => !utc.includes(e))].filter(Boolean);
  const details = examples.map(e => {
    const source = e.quote_source_url || e.source_url;
    const link = /^https?:\/\//i.test(source) ? ` · <a href="${esc(source)}">${t('原帖','Post')}</a>` : '';
    const result = utc.includes(e) ? t('UTC 跨日，北京同日', 'Different dates in UTC, same date in Beijing')
      : t('UTC 同日，北京跨日', 'Same date in UTC, different dates in Beijing');
    const stamps = format => [e.announced_at, e.observed_at].map(format).join(' → ');
    return `<p><a href="${path}#event-${esc(encodeURIComponent(e.id))}">${esc(e.id)}</a>${link} · ${result}<br>UTC · ${stamps(utcMinute)}<br>${t('北京','Beijing')} · ${stamps(at => beijingTime(at,locale))}</p>`;
  }).join('');
  const method = t(
    `共 ${resets.length} 条已确认全局重置记录，其中 ${resets.length - n} 条缺少公告或观测时间，未参与比较。首页会合并间隔不足 6 小时的重置，这里逐条计数，同一次重置可能有多条记录。观测时间不代表生效时间，也无法预测个人额度恢复。`,
    `The ledger lists ${resets.length} confirmed global reset records. We excluded ${resets.length - n} for missing timestamps. The homepage groups resets less than six hours apart. Here each record counts, even if several describe one reset. Observation does not establish when it took effect or predict your quota refresh.`);
  const body = table + `<p>${method}</p>`
    + (n ? `<p>${t('将公告和观测时间分别转为当地时间，再比较日期。各地午夜不同，纽约和洛杉矶按当日夏令时规则计算。', 'Convert both timestamps to local time before comparing dates. Midnight falls at different instants. New York and Los Angeles use the daylight saving rules in effect on each date.')}</p>` : '')
    + (details ? `<h2>${t('同一条记录，哪里跨日？公告 → 观测', 'Which dates change? Announcement → observation')}</h2>` + details : '')
    + `<p><a href="${path}">${t('完整时间线', 'Full timeline')}</a> · <a href="${notebook}">${t('用 Python 复算', 'Reproduce in Python')}</a>`
    + (updated_at ? ` · ${t('台账同步', 'Ledger synced')} ${utcMinute(updated_at)} UTC` : '') + '</p>'
    + timeZoneSnapshot(t);
  return {title, description, lead, body, graph:[{'@type':'Article', headline:title, description, url, inLanguage:locale,
    isBasedOn:csvUrl, citation:notebook}]};
}

function announcementGap(events, locale, t) {
  const {paired, changed} = dateCoverage(events);
  const heading = `<h2 id="announcement-gap">${t('为什么公告和重置记录会差一天？', 'Why can the announcement and reset fall on different dates?')}</h2>`;
  if (!paired.length) return heading + `<p>${t('暂无同时记录公告和观测时间的已确认全局重置，无法比较日期。', 'No confirmed global reset has both an announcement and an observation time on file.')}</p>`;
  const count = t(`公告可能早于实际重置。按北京时间对比，${paired.length} 条同时有公告与观测时间的已确认全局重置记录中，有 ${changed.length} 条跨日。`,
    `A reset can be announced in advance. Of ${paired.length} confirmed global reset records with both timestamps, ${changed.length} had different announcement and observation dates in Beijing (UTC+8).`);
  const example = changed[0] || paired[0];
  const stamp = at => esc(beijingTime(at, locale));
  const record = `<a href="#event-${esc(encodeURIComponent(example.id))}">${esc(example.id)}</a>`;
  const detail = t(`例如 ${record}，公告发于 ${stamp(example.announced_at)}，观测时间为 ${stamp(example.observed_at)}（均为北京时间）。这段间隔不能用来推算个人恢复时间。`,
    `For example, ${record} was announced on ${stamp(example.announced_at)} and observed on ${stamp(example.observed_at)} (both UTC+8). This gap cannot predict your account’s refresh time.`);
  return heading + `<p>${count} ${detail}</p>`;
}

// Timeline and archives count ledger rows, including multiple notices for one reset.
function eventSummary(events, period, locale) {
  const confirmed = events.filter(confirmedReset).length;
  const banked = events.filter(e => e.kind === 'banked').length;
  const pending = events.length - confirmed - banked;
  return locale === 'en'
    ? `${period} (UTC+8) · OpenAI Codex records by type — confirmed global resets: ${confirmed}, banked grants: ${banked}, pending global resets: ${pending}.`
    : `${period}（北京时间 UTC+8），OpenAI Codex 台账中有 ${confirmed} 条已确认的全局重置记录、${banked} 条备用额度记录，另有 ${pending} 条全局重置待确认。`;
}
function coverage(events) {
  if (!events.length) return {};
  return {temporalCoverage: events.length > 1 ? `${events.at(-1).at}/${events[0].at}` : events[0].at};
}

function archiveContent(month, locale, url) {
  const en = locale === 'en';
  const t = (zh, english) => en ? english : zh;
  const months = archiveMonths();
  const index = months.findIndex(entry => entry.id === month);
  const entry = months[index];
  const [year, mm] = month.split('-');
  const period = t(`${year}年${+mm}月`, new Intl.DateTimeFormat('en', {timeZone: 'Asia/Shanghai', month: 'long', year: 'numeric'})
    .format(new Date(Date.UTC(+year, +mm - 1, 1))));
  const title = t(`${period} Codex 额度重置记录｜北京时间与 UTC 对照`, `Codex Reset History for ${period} | UTC and Beijing Time`);
  const description = eventSummary(entry.events, period, locale);
  const prefix = en ? '/en' : '';
  const rows = entry.events.map(event => eventRow(event, locale, t)).join('');
  const nav = [months[index + 1], months[index - 1]].filter(Boolean)
    .map(other => `<a href="${prefix}/archive/${other.id}">${other.id}</a>`).join(' · ');
  const resets = entry.events.filter(confirmedReset);
  const dates = resets.map(event => beijingTime(event.at, locale));
  const range = dates.length > 1
    ? t(`本月首条确认记录在 ${dates.at(-1)}，末条在 ${dates[0]}。`, `The first confirmed global reset in this month’s records was at ${dates.at(-1)} and the last at ${dates[0]}.`)
    : dates.length ? t(`本月唯一一条已确认的全局重置记录在 ${dates[0]}。`, `The only confirmed global reset on file for this month was at ${dates[0]}.`)
      : t('本月台账未收录已确认的全局重置。备用额度需单独核对适用账号。', 'No confirmed global reset is on file for this month. Check each banked grant for eligibility.');
  const body = `<p>${esc(range)}</p><p><a href="${prefix}/timeline#latest">${t('查看最近一次全局重置和备用额度发放', 'Check the latest global reset and banked grant')}</a> · <a href="${prefix}/timeline">${t('完整时间线', 'Full timeline')}</a> · <a href="${prefix}/guide/${resets.length ? 'codex-reset-announcement' : 'codex-banked-reset'}">${resets.length ? t('公告与生效的区别', 'Announcement vs. effective time') : t('如何使用备用额度', 'Redeeming banked resets')}</a></p>`
    + `<h2>${t('按北京时间倒序排列', 'Newest first, Beijing time')}</h2><ol>${rows}</ol>`
    + (nav ? `<p>${t('其他月份', 'Other months')} · ${nav}</p>` : '');
  return {title, description, heading: title, body,
    graph: [{'@type': 'CollectionPage', name: title, url, description, inLanguage: locale, ...coverage(entry.events)}]};
}

function aboutContent(locale, url) {
  const en = locale === 'en';
  const t = (zh, english) => en ? english : zh;
  const title = t('关于本站 — 数据来源、统计方法与局限', 'About — Sources, Method and Limitations');
  const description = t(`Reset Tracker 整理 @thsottiaux 的 X 公告和 ${observationSite} 的观测时间。AGY 与 Claude 数据来自公开接口。本站不读取个人账号配额，与 OpenAI、Anthropic、Google 无隶属关系。`, `Reset Tracker combines @thsottiaux’s X posts with observation times from ${observationSite}. AGY and Claude data come from public APIs. We never read personal quotas and are unaffiliated with OpenAI, Anthropic or Google.`);
  const faq = [
    [t('本站的数据从哪里来？', 'Where does the data come from?'),
      codexSources(t) + t('Antigravity（Gemini）和 Claude Code 数据分别来自 agyresets.com 和 claude-resets.com 的公开接口。', ' Antigravity (Gemini) and Claude Code data come from the public APIs at agyresets.com and claude-resets.com, respectively.')],
    [t('平均间隔是怎么算的？', 'How is the average interval calculated?'),
      t('把相邻两条计入统计的记录相隔的时间相加，再除以间隔数。Codex 用重置时间，AGY 和 Claude Code 用公告时间。当前仍在等待的时间不计入平均值。', 'Add the gaps between consecutive counted records and divide by the number of gaps. Codex uses reset times. AGY and Claude Code use announcement times. The current unfinished wait is excluded from the average.')],
    [t('本站能查到我个人账号的剩余额度吗？', 'Can this site see my personal quota?'),
      t('不能。个人限额和刷新时间请在 ChatGPT「设置 → 用量」或 Codex CLI 的 /status 中查看。', 'No. Check Settings → Usage in ChatGPT or run /status in Codex CLI for personal limits and refresh times.')],
  ];
  const prefix = en ? '/en' : '';
  const body = `<h2>${t('统计方法', 'Counting rules')}</h2>`
    + `<p><a href="${prefix}/timeline">Codex</a> · ${t('时间线保留每条记录。首页只统计已确认的全局重置，优先生效时间，其次为观测时间，再用台账记录时间。距上次计入统计的重置不足 6 小时的记录不重复计数。备用额度和预告单列。', 'The timeline preserves every entry. The tracker counts confirmed global resets using the effective time, then observation time, then recorded time. Records less than six hours after the last counted reset are skipped. Banked grants and previews are listed separately.')}</p>`
    + `<p><a href="${prefix}/agy">AGY</a> · ${t('按 Antigravity 的 Gemini 配额重置公告计数，来源为', 'Gemini quota reset announcements for Antigravity come from')} <a href="https://agyresets.com/">AGY Resets</a>${t('。','. ')}<a href="${prefix}/claude">Claude Code</a> · ${t('统计重置和备用额度发放，排除单纯的限额调整，来源为', 'Counts both resets and banked grants, excluding limit changes alone. Source')} <a href="https://claude-resets.com/">Claude Resets</a>.</p>`
    + `<p>${t('最长等待包含本轮尚未结束的等待。追踪器可切换本地时间和美国太平洋时间。时间线与归档固定用北京时间（UTC+8）。', 'Longest wait includes the current wait. Trackers switch between local and US Pacific time. The timeline and archives always use Beijing time (UTC+8).')}</p>`
    + `<h2>${t('本站如何统计访问？', 'How do we measure visits?')}</h2>`
    + `<p>${t('我们在自建服务器上为多个网站提供统计服务。各站通过同源接口记录公开页面的访问路径、可见时长（如满 15 秒）、设备类别、部分操作及其结果。每个站点单独使用有效期为 30 天的第一方 HttpOnly Cookie，随机标识浏览器。', 'We run a shared analytics service on our own servers. Each site uses a same-origin endpoint to record public page paths, time visible (including the 15-second mark), device category, selected actions and their outcomes. Each site uses a separate first-party HttpOnly cookie with a random browser ID for 30 days.')}</p>`
    + `<p>${t('我们根据来源网站或推广链接里的渠道标记统计访问来源，只记录已知渠道类别。源站按天统计独立 IP，并临时比较访问频率、页面数量和浏览器主版本的变化，帮助识别自动访问。', 'We classify visits by referring site or campaign tag and keep only the source category. Our server counts distinct IPs daily. It briefly compares request rates, page counts and browser major versions to help detect automated visits.')}</p>`
    + `<p>${t('统计库保留用于去重的 IP 摘要、估算地区、计数和异常标记，浏览器事件另含脱敏网段。两类数据最多保存 30 天，不保存完整 IP、完整浏览器标识、原始来源网址、搜索词或原始推广参数。', 'We retain a keyed IP hash, estimated region, counts and risk flags. Browser events also include a masked network prefix. Both datasets expire within 30 days. We do not store raw IPs, full user agents, referring URLs, search terms or raw campaign parameters in analytics.')}</p>`
    + `<p>${t('浏览器发送 DNT（请勿跟踪）或 GPC（全球隐私控制）信号时，本站不记录该请求的独立 IP 和行为事件。Nginx 仍汇总不含 IP 的页面请求及上报状态。', 'When your browser sends a Do Not Track (DNT) or Global Privacy Control (GPC) signal, we skip IP tracking and browser events. Nginx still counts page requests and reporting statuses without IPs.')}</p>`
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
    `<h2${section.id ? ` id="${esc(section.id)}"` : ''}>${esc(section.h2)}</h2>`
    + (section.paragraphs || []).map(paragraph => `<p>${esc(paragraph)}</p>`).join('')
    + (section.code ? `<pre><code>${esc(section.code)}</code></pre>` : '')
    + (section.list?.length ? `<ul>${section.list.map(item => `<li>${esc(item)}</li>`).join('')}</ul>` : '')
  ).join('');
  const faq = article.faq || [];
  const sources = (article.sources || []).filter(source => source.label && /^https?:\/\//i.test(source.url));
  const citations = sources.map(source => source.url).filter(url => !url.startsWith('https://chatgpt.com/'));
  const related = (article.related || []).filter(name => guideSlugs.includes(name))
    .map(name => `<a href="${en ? '/en' : ''}/guide/${name}">${esc(guides[name][en ? 'en' : 'zh'].title)}</a>`).join(' · ');
  const destination = guideLinks[slug];
  const anchor = destination === 'codex' ? t('前往 Codex 首页开启浏览器通知', 'Open the Codex tracker to enable browser alerts')
    : destination === timeline ? t('核对最新全局重置和备用重置记录', 'Check the latest global resets and banked grants')
      : destination && guides[destination.slice(6)][en ? 'en' : 'zh'].title;
  const action = destination ? `<p><a href="${en ? '/en' : ''}/${destination === 'codex' ? '' : destination}${destination === timeline ? '#latest' : ''}">${esc(anchor)}</a></p>` : '';
  const date = copyDate('guide/' + slug);
  const definition = slug === 'reset-api'
    ? `<p><a href="/openapi.json">${t('获取 OpenAPI 3.0.3 接口定义（JSON）', 'Get the OpenAPI 3.0.3 definition (JSON)')}</a></p>`
    : '';
  const body = `<p>${esc(article.lead)}</p>${definition}${action}${sections}`
    + (faq.length ? '<h2 id="faq">' + t('常见问题', 'Frequently asked questions') + '</h2>' + faq.map(item => `<h3>${esc(item.q)}</h3><p>${esc(item.a)}</p>`).join('') : '')
    + `<h2 id="sources">${t('参考资料', 'References')}</h2><p>${t('正文更新于', 'Guide updated')} <time datetime="${date}">${date}</time></p>`
    + (sources.length ? `<ul>${sources.map(source => `<li><a href="${esc(source.url)}">${esc(source.label)}</a></li>`).join('')}</ul>` : '')
    + (related ? `<p>${t('相关指南', 'Related guides')}: ${related}</p>` : '');
  return {title: article.title, description: article.description, heading: article.h1 || article.title, body,
    graph: [{'@type': 'Article', headline: article.h1 || article.title, description: article.description, url, inLanguage: locale,
      dateModified:date, mainEntityOfPage:url, citation:citations},
      ...(faq.length ? [{'@type': 'FAQPage', mainEntity: faq.map(item => ({'@type': 'Question', name: item.q, acceptedAnswer: {'@type': 'Answer', text: item.a}}))}] : [])]};
}

function beijingTime(at, locale) {
  if (!at || !Number.isFinite(Date.parse(at))) return '—';
  return new Intl.DateTimeFormat(locale, {timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short'}).format(new Date(at));
}
function trackerSummary(data, locale) {
  const t = (zh, en) => locale === 'en' ? en : zh;
  const {id, latest_reset: last, stats} = data;
  const name = id === 'codex' ? 'OpenAI Codex' : id === 'agy' ? 'Antigravity Gemini' : 'Claude Code';
  if (!last) return t(`本站暂无可核对的 ${name} 配额重置记录。未收录公告无法证明今天没有重置，请在账号中核对个人用量。`,
    `No ${name} quota reset is on file. Missing announcements cannot rule out a reset. Check your account for personal usage.`);
  if (id === 'codex') return resetAnswer(data.latestCodexEvent, stats.last_reset_at, locale, t)
    + t('适用范围以公告为准，个人恢复时间请查「用量」。', ' Eligibility varies. Check Usage for your own refresh time.');
  const at = beijingTime(stats.last_reset_at, locale);
  const banked = last.kind === 'banked';
  const plans = last.plans.filter(k => !['', 'none', 'unspecified'].includes(k)).map(k => ({
    all:t('全部用户','all users'), paid:t('付费用户','paid users'), 'affected users':t('受影响用户','affected users'), 'paid plans':t('付费套餐','paid plans'),
  })[k] || k).join(', ');
  const scope = plans ? t(`适用范围为 ${plans}。`, `Applies to ${plans}.`) : t('适用范围请查原帖。', 'See the source for eligibility.');
  const kind = banked ? t('备用额度发放','banked grant') : t('配额重置','quota reset');
  return t(`本站收录的最新 ${name} 公告是${kind}，公告时间为北京时间 ${at}。${scope}个人到账情况请查看账号用量。`,
    `The latest ${name} announcement on file was a ${kind} on ${at} (UTC+8). ${scope} Check your account for personal usage.`);
}

function trackerStats(id) {
  const data = getTracker(id);
  const times = data.resets.map(reset => Date.parse(reset.reset_at || reset.announced_at)).filter(Number.isFinite).sort((a, b) => a - b);
  const gaps = times.slice(1).map((at, i) => (at - times[i]) / 86400000);
  const pct = days => gaps.length ? Math.round(gaps.filter(gap => gap <= days).length / gaps.length * 100) : null;
  return {data, gaps, pct24: pct(1), pct48: pct(2)};
}
function faqGraph(title, description, url, locale, faq) {
  return [{'@type': 'Article', headline: title, description, url, inLanguage: locale},
    {'@type': 'FAQPage', mainEntity: faq.map(([name, text]) => ({'@type': 'Question', name, acceptedAnswer: {'@type': 'Answer', text}}))}];
}
function faqBody(heading, faq) {
  return '<h2>' + heading + '</h2>' + faq.map(([q, a]) => `<h3>${esc(q)}</h3><p>${esc(a)}</p>`).join('');
}

function statusContent(locale, url) {
  const en = locale === 'en';
  const t = (zh, english) => en ? english : zh;
  const title = t('Codex、AGY 与 Claude Code 的台账更新与覆盖范围', 'Codex Data Status — Ledger Updates, Coverage and Gaps');
  const description = t('比较三个追踪器收录了多少条公告、最后一次记录和写入台账分别在何时。此处只记录公开公告。服务故障请查看 OpenAI 官方状态页。', 'Ledger freshness, coverage counts and known gaps for all three trackers. This site records public announcements; it is not OpenAI’s official status page and never reads personal account quota.');
  const rows = TRACKER_IDS.map(id => {
    const data = getTracker(id);
    const latest = data.latest_reset ? beijingTime(data.latest_reset.reset_at || data.latest_reset.announced_at, locale) : '—';
    const earliest = data.resets.length ? beijingTime(data.resets[data.resets.length - 1].reset_at || data.resets[data.resets.length - 1].announced_at, locale) : '—';
    const name = id === 'codex' ? 'Codex' : id === 'agy' ? 'AGY / Gemini' : 'Claude Code';
    return `<tr><td><a href="${en ? '/en' : ''}/${id === 'codex' ? '' : id}">${name}</a></td><td>${data.resets.length}</td><td>${esc(earliest)}</td><td>${esc(latest)}</td><td>${esc(beijingTime(data.updated_at, locale))}</td></tr>`;
  }).join('');
  const faq = [
    [t('本站能代替官方服务状态页吗？', 'Can this site replace the official status page?'),
      t('不能。本站只记录公开渠道出现过的重置公告，官方服务状态请看 OpenAI 的 status.openai.com。公告未公开、或只对部分用户生效的调整，可能不在本站台账里。', 'No. This site records reset announcements that surfaced in public channels. For official service status, see OpenAI’s status.openai.com. Unannounced resets or changes affecting only some users may be missing from this ledger.')],
    [t('数据多久更新一次？', 'How often is the data updated?'),
      t('采集程序定期检查公开来源。台账写入时间也会随例行同步刷新，即使没有新公告。最近记录一栏才是计入统计的最后一条事件时间。', 'The collector checks public sources periodically. Routine syncs can update the ledger timestamp even without a new announcement. Latest record shows the last event counted.')],
    [t('为什么找不到某次重置记录？', 'Why is a particular reset missing?'),
      t('本站只收录能在公开渠道核实的公告，并保留原帖链接。没有公开来源的事件无法确认，也不会编造补录；如你有原帖链接，可以对照时间线查看状态标注。', 'Only announcements verifiable in public channels are recorded, each with its original post. Events without a public source cannot be confirmed and are never invented to fill gaps.')],
  ];
  const {events, updated_at} = codexTimelinePayload();
  const {resets, paired, changed} = dateCoverage(events);
  const last = resets.at(-1);
  const timelinePath = en ? '/en/timeline' : '/timeline';
  const asOf = updated_at ? t(`台账同步于北京时间 ${beijingTime(updated_at, locale)}。`, `Ledger synced at ${utcMinute(updated_at)} UTC.`) : '';
  const dates = paired.length
    ? t(`时间线有 ${resets.length} 条已确认的全局重置记录。其中 ${paired.length} 条同时有公告和观测时间，按北京时间比较有 ${changed.length} 条跨日。其余 ${resets.length - paired.length} 条缺少至少一个时间，未参与比较。`,
      `Of ${resets.length} confirmed global reset records, ${paired.length} have both announcement and observation times. The two dates differ in Beijing (UTC+8) for ${changed.length} of those ${paired.length}. The other ${resets.length - paired.length} lack at least one timestamp and are excluded.`)
    : t('暂无同时记录公告与观测时间的已确认全局重置，无法比较日期。', 'No confirmed global reset has both timestamps. A date comparison is unavailable.');
  const body = `<h2 id="codex-coverage">${t('哪些 Codex 记录可以比较日期？', 'Which Codex records have comparable dates?')}</h2>`
    + (last ? `<p>${esc(resetAnswer(last, last.at, locale, t))} ${esc(asOf)} <a href="${timelinePath}#event-${esc(encodeURIComponent(last.id))}">${t('核对这条记录', 'Check this record')}</a></p>` : '')
    + `<p>${esc(dates)} <a href="${timelinePath}#announcement-gap">${t('查看跨日算例', 'Compare the dates')}</a> · <a href="https://gist.github.com/chendaleiQ/6a8453f5c3bf41e51458f9e765634d3a">${t('用 Python 复算', 'Reproduce with Python')}</a></p>`
    + `<h2>${t('台账覆盖与更新', 'Ledger coverage and freshness')}</h2>`
    + `<p>${t('均为北京时间（UTC+8）。Codex 统计已确认的全局重置，AGY 和 Claude Code 按公告时间统计，Claude Code 含备用额度发放。', 'All times use Beijing time (UTC+8). Codex counts confirmed global resets. AGY and Claude Code use announcement times. Claude Code includes banked grants.')} <a href="${en ? '/en' : ''}/about">${t('统计方法', 'Counting rules')}</a></p>`
    + `<p>${t('下表把同一轮的 Codex 重置合并计数，上面的日期对比保留每条记录。', 'This table groups Codex resets in the same wave. The date comparison above counts individual records.')}</p>`
    + `<div class="table-wrap" tabindex="0"><table><thead><tr><th>${t('追踪对象', 'Tracker')}</th><th>${t('计入条数', 'Count')}</th><th>${t('最早记录', 'Earliest record')}</th><th>${t('最近记录', 'Latest record')}</th><th>${t('台账写入时间', 'Ledger updated')}</th></tr></thead><tbody>${rows}</tbody></table></div>`
    + faqBody(t('常见问题', 'Frequently asked questions'), faq);
  return {title, description, heading: title, body, graph: faqGraph(title, description, url, locale, faq)};
}

function probabilityContent(locale, url) {
  const en = locale === 'en';
  const t = (zh, english) => en ? english : zh;
  const entry = extraGuides.find(guideEntry => guideEntry.id === 'guide/codex-reset-probability');
  const title = en ? `Codex ${entry.enTitle}` : `Codex ${entry.zhTitle}`;
  const prefix = en ? '/en' : '';
  const per = TRACKER_IDS.map(id => {
    const {data, gaps, pct24, pct48} = trackerStats(id);
    const name = id === 'codex' ? 'Codex' : id === 'agy' ? 'AGY / Gemini' : 'Claude Code';
    return {id, name, avg: data.stats.avg_interval_days, gaps: gaps.length, pct24, pct48};
  });
  const codex = per.find(row => row.id === 'codex');
  const description = !codex.gaps ? t('Codex 暂无完整历史间隔，无法计算 24 小时和 48 小时重置频率。', 'There are no complete Codex reset intervals yet to calculate 24-hour or 48-hour frequencies.')
    : t(`Codex 的 ${codex.gaps} 个完整历史间隔中，${codex.pct24}% 不超过 24 小时，${codex.pct48}% 不超过 48 小时。历史频率不能预测下次重置时间。`,
      `Of ${codex.gaps} completed Codex reset intervals, ${codex.pct24}% lasted up to 24 hours and ${codex.pct48}% up to 48 hours. These figures cannot predict the next reset.`);
  const percent = value => value == null ? '—' : value + '%';
  const rows = per.map(row => `<tr><td><a href="${prefix}/${row.id === 'codex' ? '' : row.id}">${row.name}</a></td><td>${row.gaps}</td><td>${row.avg ?? '—'}</td><td>${percent(row.pct24)}</td><td>${percent(row.pct48)}</td></tr>`).join('');
  const faq = [
    [t('这个概率是怎么算出来的？', 'How is this probability calculated?'),
      t('把不超过 24 小时的间隔数除以全部已结束的间隔数，得到第一列百分比。第二列把上限放宽到 48 小时，所以包括第一列的样本。当前仍在等待的时间不计入分母。', 'Divide the number of intervals lasting up to 24 hours by all completed intervals. The 48-hour column includes the 24-hour subset. Both exclude the ongoing wait.')],
    [t('这个概率准吗？能预测下一次重置吗？', 'Is it accurate enough to predict the next reset?'),
      t('不能当作预测。重置由官方公告决定，历史频率只说明过去的节奏；样本越少、规则越变，参考价值越有限。本页数字会在台账更新时自动重算。', 'Treat it as history, not a forecast. Resets are decided by official announcements; historical frequency only describes past rhythm, and its value shrinks with small samples or changing rules. Figures recompute whenever the ledger updates.')],
    [t('个人 5 小时限额也有这个概率吗？', 'Does my personal five-hour window have a probability too?'),
      t('没有。这里统计公开事件之间的间隔。个人限额取决于套餐和用量，重置可能改变下次刷新时间。请在账号的用量页查看。', 'No. These intervals measure public events. Personal limits vary by plan and usage. A reset can change your next refresh time, so check Usage in your account.')],
  ];
  const body = `<h2>${t('三个追踪器的历史频率', 'Historical frequencies for all three trackers')}</h2>`
    + `<div class="table-wrap" tabindex="0"><table><thead><tr><th>${t('追踪对象', 'Tracker')}</th><th>${t('间隔数', 'Intervals')}</th><th>${t('平均间隔（天）', 'Average (days)')}</th><th>≤ 24h</th><th>≤ 48h</th></tr></thead><tbody>${rows}</tbody></table></div>`
    + `<p>${t('Codex 按已确认的全局重置计算，AGY 和 Claude Code 按公告时间计算。Claude Code 还包含备用额度发放，三者不能直接比较。', 'Codex uses confirmed global resets. AGY and Claude Code use announcement times. Claude Code also includes banked grants, which limits comparisons.')} <a href="${prefix}/about">${t('统计方法', 'Counting rules')}</a> · <a href="${prefix}/timeline">${t('核对 Codex 记录', 'Check Codex records')}</a></p>`
    + faqBody(t('常见问题', 'Frequently asked questions'), faq);
  return {title, description, heading: title, body, graph: faqGraph(title, description, url, locale, faq)};
}

function trackerGuideContent(kind, locale, url) {
  const en = locale === 'en';
  const t = (zh, english) => en ? english : zh;
  const isAgy = kind === 'agy';
  const entry = extraGuides.find(guideEntry => guideEntry.id === (isAgy ? 'guide/agy-gemini-reset' : 'guide/claude-code-reset'));
  const title = en ? entry.enTitle : entry.zhTitle;
  const data = getTracker(kind);
  const latest = trackerSummary(data, locale);
  const prefix = en ? '/en' : '';
  const trackerRoute = prefix + (isAgy ? '/agy' : '/claude');
  const faq = isAgy ? [
    [t('AGY 的重置数据从哪里来？', 'Where does AGY reset data come from?'),
      t('同步自 agyresets.com 的公开接口，该接口整理自 Antigravity 团队在 X 上的公开公告。每条记录都保留原帖链接，可以回去核对日期和原文。', 'Synced from the agyresets.com public API, which compiles Antigravity team announcements from X. Every record keeps its original post link for verification.')],
    [t('Gemini 个人额度剩多少，在哪里看？', 'Where can I see my personal Gemini quota?'),
      t('本站不读取个人账号配额，只记录团队公开的重置公告。个人额度请在你账号自己的用量界面查看；本站的平均间隔统计的是公告历史，不是你个人的窗口。', 'This site never reads personal account quota; it records the team’s public reset announcements. Check your personal allowance in your own account’s usage view. Interval statistics here describe announcement history, not your personal window.')],
    [t('平均间隔是怎么算的？', 'How is the average interval calculated?'),
      t('只统计已确认的重置，相邻两次的实际间隔取平均；完整方法见关于页。', 'Only confirmed resets count, and the average uses actual gaps between consecutive resets. See the About page for the full method.')],
  ] : [
    [t('Claude 的重置数据从哪里来？', 'Where does Claude reset data come from?'),
      t('来自 claude-resets.com 的公开 API（providers.claude.events）。每条记录保留原始公告链接，可以核对日期、适用范围和原文。', 'From the claude-resets.com public API (providers.claude.events). Every record keeps its original announcement link so dates, scope and wording can be checked.')],
    [t('备用额度也算一次重置吗？', 'Do banked grants count as resets?'),
      t('算。本站统计包含已核实的备用额度发放（banked），页面上会用“备用重置”标签单独标明；纯粹的限额参数调整不计入重置次数。', 'Yes. Statistics include verified banked grants, labeled “Banked reset” on the page, while pure limit-parameter adjustments are not counted as resets.')],
    [t('Claude Code 个人剩余额度在哪里看？', 'Where can I see my personal Claude Code allowance?'),
      t('请在 Claude Code 自己的用量界面查看本账号的额度。本站只记录公开公告，不读取任何个人账号数据。', 'Check your own account’s usage view in Claude Code. This site records public announcements only and never reads personal account data.')],
  ];
  const {stats, latest_reset: last} = data;
  const count = key => data.resets.filter(row => row.kind === key).length;
  const description = isAgy
    ? t(`Antigravity Gemini 的 ${stats.total} 条重置公告中，${count('weekly')} 条标记为每周配额，${count('rate_limit')} 条标记为速率限制，其余未注明具体类型。请核对原帖中列出的模型和套餐。`,
      `Of ${stats.total} Antigravity Gemini announcements, ${count('weekly')} were tagged as weekly quota resets and ${count('rate_limit')} as rate limit resets. The rest have no specific type. Check each post for eligible models and plans.`)
    : t(`Claude Code 共收录 ${count('reset')} 条配额重置、${count('banked')} 条备用额度发放。备用额度公告不代表个人配额已自动刷新。单纯的限额调整不计入统计。`,
      `The Claude Code ledger counts ${count('reset')} quota resets and ${count('banked')} banked grants. A grant announcement alone does not show that your quota was refreshed. Limit changes alone are excluded.`);
  const source = /^https?:\/\//i.test(last?.url) ? `<a href="${esc(last.url)}">${t('查看原帖', 'Original post')} @${esc(last.author)}</a> · ` : '';
  const expiry = last?.usable_until ? t(`公告中的使用截止时间为北京时间 ${beijingTime(last.usable_until, locale)}。`, `The stated redemption deadline is ${beijingTime(last.usable_until, locale)} (UTC+8).`) : '';
  const gaps = stats.avg_interval_days == null ? '' : t(`这 ${stats.total - 1} 个公告间隔平均为 ${stats.avg_interval_days} 天，中位数为 ${stats.median_interval_days} 天。`,
    `Across ${stats.total - 1} announcement intervals, the mean was ${stats.avg_interval_days} days and the median was ${stats.median_interval_days} days.`);
  const body = `<p>${esc(gaps)} <a href="${prefix}/about">${t('统计方法', 'Counting rules')}</a></p>`
    + `<h2>${t('最近一条公告', 'Latest announcement')}</h2><p>${esc(latest)} ${esc(expiry)}</p>`
    + `<p>${source}<a href="${trackerRoute}">${t('全部公告','All announcements')}</a></p>`
    + faqBody(t('常见问题', 'Frequently asked questions'), faq);
  const graph = faqGraph(title, description, url, locale, faq);
  if (source) graph[0].citation = last.url;
  return {title, description, heading: title, body, graph};
}

function topicContent(id, locale, url) {
  const en = locale === 'en';
  const t = (zh, english) => en ? english : zh;
  const month = archiveId(id);
  if (month) return archiveContent(month, locale, url);
  if (id === deadlines) return deadlineContent(locale, url, t, codexSources(t, true), revision);
  if (id === timeZones) return timeZoneContent(locale, url, t);
  if (id === about) return aboutContent(locale, url);
  if (id === status) return statusContent(locale, url);
  if (id === 'guide/codex-reset-probability') return probabilityContent(locale, url);
  if (id === 'guide/agy-gemini-reset') return trackerGuideContent('agy', locale, url);
  if (id === 'guide/claude-code-reset') return trackerGuideContent('claude', locale, url);
  if (id.startsWith('guide/')) return guideContent(id.slice('guide/'.length), locale, url);
  // Timeline (id === timeline)
  const title = t('Codex 重置记录与日历 · 北京时间完整历史', 'Codex Usage Reset History · Full Timeline in Beijing Time');
  const snapshot = codexTimelinePayload();
  const events = snapshot.events.slice().reverse();
  const latest = latestEvents(events, snapshot.updated_at, locale, t);
  const months = archiveMonths(events);
  const period = months.length ? `${months.at(-1).id} – ${months[0].id}` : t('完整历史', 'Full history');
  const description = eventSummary(events, period, locale);
  const rows = events.map(event => eventRow(event, locale, t)).join('');
  const prefix = en ? '/en' : '';
  const monthLinks = months.map(entry => `<a href="${prefix}/archive/${entry.id}">${entry.id} (${entry.events.length})</a>`).join(' · ');
  return {title, description, heading: title,
    body: latest.body + announcementGap(events, locale, t)
      + `<p><a href="${en ? '/en' : ''}/time-zones">${t('对照五个时区的跨日记录', 'Compare dates across five time zones')}</a></p>`
      + `<h2 id="download">${t('如何免费下载 Codex 重置历史？', 'How can I download the Codex reset history for free?')}</h2>`
      + `<p><a href="/timeline.csv" download="codex-reset-timeline.csv">${t('下载全部记录（CSV）', 'Download all records (CSV)')}</a> · <a href="/api/timeline">${t('完整台账（JSON）', 'Full ledger (JSON)')}</a> · <a href="/feed.xml">${t('订阅 Codex 公告（RSS）', 'Subscribe to Codex announcements (RSS)')}</a> · <a href="${prefix}/guide/reset-api#resets">${t('免费只读 API 与历史记录示例', 'Free read-only API and reset history examples')}</a></p>`
      + `<p>${t('无需注册或密钥。CSV 按时间从早到晚，每条公开记录一行，附原帖链接。同一轮可能有多条记录。只看已确认的全局重置，请筛选', 'No account or API key is required. The CSV lists one public record per row, oldest first, with source links. Several rows can refer to the same reset. To isolate confirmed global resets, filter for')} <code>kind=reset</code> ${t('和', 'and')} <code>state=confirmed</code>${t('。','.')}</p>`
      + `<p>${t('事件时间同时列出 UTC 和北京时间，time_basis 标明生效、观测或记录。复算上面的跨日比例时，在 cross_day_beijing 列统计 1（跨日）与 0（同日）。空白表示不适用或缺少时间，跳过不计。', 'Event times appear in UTC and Beijing time. The time_basis field distinguishes effective, observed and recorded times. To repeat the comparison above, count 1 (different dates) and 0 (same date) in cross_day_beijing. Skip blanks for missing or inapplicable pairs.')}</p>`
      + `<h2>${t('按月查看记录', 'Browse records by month')}</h2><p>${monthLinks}</p>`
      + `<p>${t('按北京时间（UTC+8）归档。全局重置优先按生效或观测时间排序，其他事件按记录时间排序。括号内为记录条数，首页会合并同一轮的重置。', 'All dates use Beijing time (UTC+8). Global resets use the effective or observed time when available. Other events use the recorded time. Monthly counts include every record. The tracker groups resets from the same wave.')} <a href="${prefix}/about">${t('统计方法', 'Counting rules')}</a></p>`
      + `<h2>${t('重置与备用额度公告', 'Reset and banked grant announcements')}</h2><ol>${rows}</ol>`,
    graph: [{'@type': 'CollectionPage', name: title, url, description, inLanguage: locale},
      {'@type': 'Dataset', name: title, url, description, inLanguage: locale, ...coverage(events),
        ...(latest.citations.length ? {citation:latest.citations} : {}), isAccessibleForFree:true,
        distribution: [
          {'@type':'DataDownload', encodingFormat:'text/csv', contentUrl:new URL('/timeline.csv', url).href},
          {'@type':'DataDownload', encodingFormat:'application/json', contentUrl:new URL('/api/timeline', url).href},
        ]}]};
}
module.exports = {copyDate, trackerSummary, topics, timeline, timeZones, guide, guideSlugs, about, status, extraGuides, archiveId, archiveMonths, topicContent};
