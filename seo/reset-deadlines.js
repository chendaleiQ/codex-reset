'use strict';

const {esc} = require('./html');
const {posts, days, changes} = require('./december-2026.json');
const deadlines = 'reset-deadlines';
const postCsv = '/codex-deadlines-2026-12.csv';
const logCsv = '/codex-collection-2026-12.csv';
const hour = 3600_000;
const local = (at, offset) => new Date(Date.parse(at) + offset * hour).toISOString().slice(0, 19);

// All annotations in this fixed sample refer to December, PST = UTC−8.
// Interpret the date before translating the clock. Never infer an hour for EOD.
const cases = posts.map(row => {
  if (row.hourPst === null) return {...row, deadline:null, gap:null};
  const day = local(row.posted, -8).slice(0, 10);
  const start = Date.parse(day + 'T00:00:00-08:00');
  const deadline = new Date(start + (row.hourPst + (row.day === 'tomorrow' ? 24 : 0)) * hour).toISOString();
  return {...row, deadline, gap:(Date.parse(row.observed) - Date.parse(deadline)) / 1000};
});
const exportRows = rows => rows.map(row => row.join(',')).join('\r\n') + '\r\n';
const deadlineTable = exportRows([
  ['event_id','posted_at_utc','wording','pst_day_rule','deadline_pst','deadline_utc','deadline_beijing','observed_at_utc','observed_minus_deadline_seconds','post_url'],
  ...cases.map(e => [e.id, e.posted, e.rule, e.day, e.deadline && local(e.deadline,-8) + '-08:00', e.deadline,
    e.deadline && local(e.deadline,8) + '+08:00', e.observed, e.gap, e.post]),
]);

// The archived minute counts are losslessly stored as exceptions to one
// successful collection per minute. The journal did not identify event IDs.
const collectionTable = exportRows([
  ['date_utc','minutes_with_success','successful_checks','missing_minutes_utc','duplicate_minutes_utc','added_at_utc','upgraded_at_utc'],
  ...days.map(d => {
    const times = kind => changes.filter(c => c.utc.startsWith(d.date) && c[kind]).map(c => c.utc.slice(11,19)).join('|');
    const minutes = 1440 - d.missing.length;
    return [d.date, minutes, minutes + d.twice.length, d.missing.join('|'), d.twice.join('|'), times('added'), times('upgraded')];
  }),
]);
const downloads = new Map([[postCsv,deadlineTable],[logCsv,collectionTable]]);

function deadlineContent(locale, url, t, sources, revision) {
  const prefix = locale === 'en' ? '/en' : '';
  const title = t('Codex 说下午 4 点前重置，多久能看到记录？', 'When were Codex resets observed relative to 4 pm PST?');
  const description = t(
    '2026 年 12 月 1 至 28 日，4 条 Codex 全局重置公告给出太平洋标准时间下午 4 点的截止点。3 条在这之前有观测记录，1 条在之后 2 分 32 秒才有记录。观测不能证明个人额度何时恢复。',
    'Four Codex notices from December 1–28, 2026 set a 4 pm PST deadline. Three observations came before it, one came 2 minutes 32 seconds after. These timestamps cannot tell when your personal quota refreshed.');
  const download = path => `<a href="${path}" download>${esc(new URL(path,url).href)}</a>`;
  const clock = at => local(at, locale === 'en' ? 0 : 8).slice(5).replace('T',' ');
  const label = t('北京时间，UTC+8','UTC');
  function gapText(seconds) {
    const n = Math.abs(seconds);
    const time = [Math.floor(n/3600), Math.floor(n/60)%60, n%60].map(x => String(x).padStart(2,'0')).join(':');
    return (seconds < 0 ? '−' : '+') + time;
  }
  const rows = cases.filter(c => c.deadline).map(c =>
    `<tr><th scope="row"><a href="${esc(c.post)}">${c.id}</a></th><td>${c.hourPst}:00</td><td>${clock(c.deadline)}</td><td>${clock(c.observed)}</td><td>${gapText(c.gap)}</td></tr>`).join('');
  const source = i => `<a href="${esc(cases[i].post)}">${cases[i].id}</a>`;
  const minutes = days.reduce((n,d) => n + 1440 - d.missing.length,0);
  const body = `<p>${t('冬季下午 4 点 PST 对应次日北京时间早上 8 点。例子取自 12 月 25 日的第二条公告。发帖时北京已经是 26 日，但“明天”按发帖地算，截止点是北京 27 日早上 8 点。观测记录出现在 06:33:59。','At 4 pm PST it is already 08:00 the next morning in Beijing. The second December 25 post said “tomorrow”. The deadline was December 26 at 4 pm PST, or December 27 at 08:00 in Beijing. The observation was at 06:33:59 Beijing time.')} <a href="${prefix}/timeline#event-r067">r067</a></p>`
    + `<h2 id="cases">${t('6 条写明截止时刻的公告','Six notices with a specific cutoff')}</h2>`
    + `<p>${t('全部 6 条中，观测早于截止点的有 3 条，晚于截止点的有 3 条。差值用观测时间减去截止时间。正值只能说明记录出现得晚，无法据此判断重置是否迟到。','Across all six cutoffs, three observations came before and three after. Subtract the cutoff from the observation. A positive difference alone cannot establish that the reset was late.')}</p>`
    + `<div class="table-wrap" tabindex="0"><table><thead><tr><th>${t('原帖','Post')}</th><th>PST</th><th>${t('截止','Cutoff')} · ${label}</th><th>${t('观测','Observed')} · ${label}</th><th>${t('差值','Difference')} (h:m:s)</th></tr></thead><tbody>${rows}</tbody></table></div>`
    + `<p>${t('按公告发布时间的 UTC 日期取样。8 条有观测时间的已确认记录中，','We selected eight confirmed records by UTC post date with a recorded observation. ')}${source(0)} ${t('只说大约几点，','gave an approximate time and ')}${source(1)} ${t('只说当天结束前。两条均保留在下载表中，不计入截止时间比较。','specified end of day. Both stay in the file and are excluded from the cutoff comparison.')}</p>`
    + `<p>${t('逐帖核对原文，把“今天”和“明天”放回 PST 日历。r064、r069 未另写日期，按发帖当天算。这里 6 条都在冬季，采用 UTC−8。仅看明确写了今天或明天的 4 条，早于和晚于截止点的各 2 条。','We checked each post against the PST calendar. For r064 and r069 we assumed the same day because no other date was specified. All six dates use winter PST (UTC−8). Keeping only the four with explicit day references leaves two earlier and two later observations.')}</p>`
    + `<p>${sources} <a href="${esc(revision)}#file-codex-reset-2026-12-29-csv">${t('原始时间表 · 修订版','Source snapshot · revision 2')}</a></p>`
    + `<p>${t('8 条逐帖标注和差值，单位为秒','All eight annotations and offsets in seconds')}<br>${download(postCsv)}</p>`
    + `<h2 id="collection">${t('本站采集器实际记下了什么？','What did this tracker actually record?')}</h2>`
    + `<p>${t(`12 月 21 至 28 日的 11,520 分钟里，本站有 ${minutes.toLocaleString('en-US')} 分钟记下成功采集。按 UTC 分钟去重，有 9 分钟没有成功记录，另有 2 分钟各记下两次。期间台账新增 4 条，另有 2 次预告转为确认。`,
      `From December 21 through 28 UTC, our collector logged a successful check in ${minutes.toLocaleString('en-US')} of 11,520 minutes. Nine minutes had no success logged and two had two checks each. The ledger gained four records and upgraded two announcements to confirmed.`)}</p>`
    + `<p>${t('下载表列出每天缺少成功记录的分钟、重复分钟和发生变更的时刻。旧日志没有事件编号，不能据此推算某条公告在本站首次出现的时间。','The daily file lists missing minutes, duplicate minutes and change times. Historical logs lack event IDs, so individual first sightings cannot be inferred.')}<br>${download(logCsv)}</p>`
    + `<p>${t('新采集的事件可在','For newly collected records, see')} <a href="/api/timeline">/api/timeline</a> · <code>first_collected_at</code> ${t('是本站首次收录时间，','is the first collection by this tracker.')} <code>first_confirmed_at</code> ${t('是本站首次记为确认的时间。没有记录就留空，不补推。','is when this tracker first recorded confirmation. Missing timestamps stay unknown.')}</p>`
    + `<p>${t('引用时请注明 CodexReset《2026 年 12 月重置截止时间与观测对照》，2026-12-29 版。','Please cite CodexReset, December 2026 reset deadlines and observations, 2026-12-29 edition.')} <a href="${prefix}/time-zones">${t('五个时区的跨日对照','Compare five time zones')}</a></p>`;
  return {title, description, body, graph:[
    {'@type':'Article', headline:title, description, url, inLanguage:locale, datePublished:'2026-12-29', citation:posts.map(e=>e.post)},
    {'@type':'Dataset', name:title, description, url, inLanguage:locale, isAccessibleForFree:true, version:'2026-12-29',
      creator:{'@type':'Organization',name:'CodexReset',url:new URL('/',url).href}, temporalCoverage:'2026-12-01/2026-12-28',
      distribution:[...downloads.keys()].map(path=>({'@type':'DataDownload', encodingFormat:'text/csv',contentUrl:new URL(path,url).href}))},
  ]};
}

module.exports = {deadlines, downloads, deadlineContent};
