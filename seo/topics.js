'use strict';
const {codexTimelinePayload, getTracker, TRACKER_IDS} = require('../lib/trackers');
const {esc} = require('./html');
const guides = require('./guides.json');

const timeline = 'timeline';
const about = 'about';
const status = 'status';
// Editorial guides restored from the pre-v2 site (seo/articles.js in git
// history). Their URLs were indexed before the Dec 2026 rewrite dropped
// them behind redirects to the homepage.
const guideSlugs = [
  'codex-reset', 'codex-5-hour-limit', 'codex-banked-reset', 'codex-quota-run-out',
  'codex-reset-alert', 'codex-usage-limit-today', 'codex-weekly-limit', 'codex-http-429',
  'codex-reset-time', 'codex-reset-announcement', 'codex-reset-faq',
];
const guide = 'guide/codex-5-hour-limit';
// Hand-written guides whose bodies are computed from live ledgers, so they
// cannot live in the static guides.json collection above.
const extraGuides = [
  {id: 'guide/codex-reset-probability', zhTitle: '重置概率怎么看？24 小时与 48 小时历史频率', enTitle: 'Reset Probability: 24h and 48h Historical Frequency'},
  {id: 'guide/agy-gemini-reset', zhTitle: 'Antigravity Gemini 配额重置怎么看？记录与间隔说明', enTitle: 'Antigravity Gemini Quota Resets: History and Intervals Explained'},
  {id: 'guide/claude-code-reset', zhTitle: 'Claude Code 配额重置怎么看？备用额度与限额调整', enTitle: 'Claude Code Quota Resets: Banked Grants and Limit Changes Explained'},
];
const topics = [timeline, about, status, ...guideSlugs.map(slug => 'guide/' + slug), ...extraGuides.map(guideEntry => guideEntry.id)];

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

function beijingTime(at, locale) {
  return new Intl.DateTimeFormat(locale, {timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short'}).format(new Date(at));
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
  const title = t('Codex 服务状态 — 数据更新、台账覆盖与缺口', 'Codex Data Status — Ledger Updates, Coverage and Gaps');
  const description = t('本站三个追踪器的台账更新时间、覆盖条数与数据缺口说明。本站记录公开公告，不是 OpenAI 官方服务状态页，也不读取个人账号配额。', 'Ledger freshness, coverage counts and known gaps for all three trackers. This site records public announcements; it is not OpenAI’s official status page and never reads personal account quota.');
  const rows = TRACKER_IDS.map(id => {
    const {data} = trackerStats(id);
    const latest = data.latest_reset ? beijingTime(data.latest_reset.reset_at || data.latest_reset.announced_at, locale) : '—';
    const earliest = data.resets.length ? beijingTime(data.resets[data.resets.length - 1].reset_at || data.resets[data.resets.length - 1].announced_at, locale) : '—';
    const name = id === 'codex' ? 'Codex' : id === 'agy' ? 'AGY / Gemini' : 'Claude Code';
    return `<tr><td>${name}</td><td>${data.resets.length}</td><td>${esc(earliest)}</td><td>${esc(latest)}</td><td>${esc(beijingTime(data.updated_at, locale))}</td></tr>`;
  }).join('');
  const faq = [
    [t('本站能代替官方服务状态页吗？', 'Can this site replace the official status page?'),
      t('不能。本站只记录公开渠道出现过的重置公告，官方服务状态请看 OpenAI 的 status.openai.com。公告未公开、或只对部分用户生效的调整，可能不在本站台账里。', 'No. This site records reset announcements that surfaced in public channels. For official service status, see OpenAI’s status.openai.com. Unannounced resets or changes affecting only some users may be missing from this ledger.')],
    [t('数据多久更新一次？', 'How often is the data updated?'),
      t('采集程序会定期同步三个公开来源并校验后写入台账；本页的“最后更新时间”就是台账最近一次实质更新的北京时间，也可以看各追踪器页脚的更新时间核对。', 'The collector periodically syncs all three public sources, validates them, and writes the ledgers. “Last updated” above is the most recent material ledger change in Beijing time; each tracker footer shows the same timestamp.')],
    [t('为什么找不到某次重置记录？', 'Why is a particular reset missing?'),
      t('本站只收录能在公开渠道核实的公告，并保留原帖链接。没有公开来源的事件无法确认，也不会编造补录；如你有原帖链接，可以对照时间线查看状态标注。', 'Only announcements verifiable in public channels are recorded, each with its original post. Events without a public source cannot be confirmed and are never invented to fill gaps.')],
  ];
  const body = `<p>${esc(description)}</p>`
    + `<h2>${t('台账覆盖与更新', 'Ledger coverage and freshness')}</h2>`
    + `<table><thead><tr><th>${t('追踪对象', 'Tracker')}</th><th>${t('已确认重置', 'Confirmed resets')}</th><th>${t('最早记录（北京时间）', 'Earliest record (Beijing time)')}</th><th>${t('最近一次重置', 'Latest reset')}</th><th>${t('台账更新于', 'Ledger updated')}</th></tr></thead><tbody>${rows}</tbody></table>`
    + faqBody(t('常见问题', 'Frequently asked questions'), faq);
  return {title, description, heading: title, body, graph: faqGraph(title, description, url, locale, faq)};
}

function probabilityContent(locale, url) {
  const en = locale === 'en';
  const t = (zh, english) => en ? english : zh;
  const entry = extraGuides.find(guideEntry => guideEntry.id === 'guide/codex-reset-probability');
  const title = en ? `Codex ${entry.enTitle}` : `Codex ${entry.zhTitle}`;
  const description = t('用台账历史间隔计算的 24 小时 / 48 小时重置频率：这是过去实际发生的比例，不是预测。含 Codex、AGY 与 Claude 三个追踪器的样本数和平均间隔。', '24-hour and 48-hour reset frequencies computed from ledger history: the share of past intervals that actually landed within one or two days. Includes sample sizes and average intervals for Codex, AGY and Claude.');
  const per = TRACKER_IDS.map(id => {
    const {data, gaps, pct24, pct48} = trackerStats(id);
    const name = id === 'codex' ? 'Codex' : id === 'agy' ? 'AGY / Gemini' : 'Claude Code';
    return {name, total: data.stats.total, avg: data.stats.avg_interval_days, gaps: gaps.length, pct24, pct48};
  });
  const codex = per[0];
  const rows = per.map(row => `<tr><td>${row.name}</td><td>${row.gaps}</td><td>${row.avg ?? '—'}</td><td>${row.pct24 ?? '—'}%</td><td>${row.pct48 ?? '—'}%</td></tr>`).join('');
  const faq = [
    [t('这个概率是怎么算出来的？', 'How is this probability calculated?'),
      t(`取台账中相邻两次已确认重置的实际间隔，统计间隔不超过 1 天、2 天的比例。Codex 当前有 ${codex.gaps} 个历史间隔，24 小时内发生过重置的占 ${codex.pct24 ?? '—'}%，48 小时内占 ${codex.pct48 ?? '—'}%。`, `It uses the actual gaps between consecutive confirmed resets in the ledger and counts the share that landed within one or two days. Codex currently has ${codex.gaps} historical intervals: ${codex.pct24 ?? '—'}% landed within 24 hours and ${codex.pct48 ?? '—'}% within 48 hours.`)],
    [t('这个概率准吗？能预测下一次重置吗？', 'Is it accurate enough to predict the next reset?'),
      t('不能当作预测。重置由官方公告决定，历史频率只说明过去的节奏；样本越少、规则越变，参考价值越有限。本页数字会在台账更新时自动重算。', 'Treat it as history, not a forecast. Resets are decided by official announcements; historical frequency only describes past rhythm, and its value shrinks with small samples or changing rules. Figures recompute whenever the ledger updates.')],
    [t('个人 5 小时限额也有这个概率吗？', 'Does my personal five-hour window have a probability too?'),
      t('没有。个人窗口按账号自己的使用时间滚动（从第一次请求开始计时 5 小时），和这里统计的官方全局重置是两件不同的事。本站也不读取任何个人账号数据。', 'No. Your personal window rolls on your own usage (five hours from your first request), which is separate from the official global resets counted here. This site never reads personal account data.')],
  ];
  const body = `<p>${t('先把话说清楚：下面是历史频率——过去的实际间隔里，有多少在 1 天或 2 天内又发生了一次重置。它不是预测，也不承诺下一次重置的时刻。', 'First, the caveat: the figures below are historical frequencies — the share of actual past intervals that ended within one or two days. They are not a forecast and promise nothing about the next reset.')}</p>`
    + `<h2>${t('三个追踪器的历史频率', 'Historical frequencies for all three trackers')}</h2>`
    + `<table><thead><tr><th>${t('追踪对象', 'Tracker')}</th><th>${t('历史间隔样本', 'Interval samples')}</th><th>${t('平均间隔（天）', 'Average interval (days)')}</th><th>24h</th><th>48h</th></tr></thead><tbody>${rows}</tbody></table>`
    + `<p>${t(`以 Codex 为例：${codex.gaps} 个历史间隔中，平均每 ${codex.avg ?? '—'} 天发生一次重置。想了解某一次具体重置的日期和原文，去对应语言的时间线或追踪器首页查看。`, `For Codex: resets averaged every ${codex.avg ?? '—'} days across ${codex.gaps} historical intervals. For the date and original text of any single reset, see the timeline or tracker homepage in your language.`)}</p>`
    + faqBody(t('常见问题', 'Frequently asked questions'), faq);
  return {title, description, heading: title, body, graph: faqGraph(title, description, url, locale, faq)};
}

function trackerGuideContent(kind, locale, url) {
  const en = locale === 'en';
  const t = (zh, english) => en ? english : zh;
  const isAgy = kind === 'agy';
  const entry = extraGuides.find(guideEntry => guideEntry.id === (isAgy ? 'guide/agy-gemini-reset' : 'guide/claude-code-reset'));
  const title = en ? entry.enTitle : entry.zhTitle;
  const description = isAgy
    ? t('Antigravity 团队公布的 Gemini 配额重置记录怎么看：数据来源、最近一次重置、平均间隔与公告原文如何对应。', 'How to read Antigravity Gemini quota reset records: data sources, the latest reset, average intervals and original announcements.')
    : t('Claude Code 配额重置记录怎么看：备用额度计入统计、限额调整不算重置，以及类型、状态与原始公告如何对应。', 'How to read Claude Code quota reset records: banked grants count as resets, limit adjustments do not, and how types, statuses and original announcements line up.');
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
  const body = `<p>${esc(description)}</p>`
    + `<h2>${isAgy ? t('先看最近一次，再看历史', 'Latest reset first, then history') : t('先分清三类事件', 'Separate three kinds of events')}</h2>`
    + `<p>${isAgy
      ? t(`追踪器首页先显示最近一次 Gemini 配额重置和平均间隔，下面是按日期划分的重置历史热图与全部公告列表，每条都附原帖。本页的数字来自站点台账：台账由公开接口同步、校验后保存，方法见<a href="${prefix}/about">关于页</a>。想找某次重置的日期，去<a href="${trackerRoute}">追踪器首页</a>的公告列表按日期查找。`, `The tracker homepage leads with the latest Gemini quota reset and average interval, followed by a date-based reset heatmap and the full announcement list with original-post links. Figures come from the site ledger, synced and validated from the public API — see the <a href="${prefix}/about">About page</a> for the method. To find a specific reset date, browse the announcements on the <a href="${trackerRoute}">tracker homepage</a>.`)
      : t(`Claude 的公开事件分三类：已确认的配额重置（本站计数）、备用额度发放（同样计数，页面单列标签）、以及限额参数调整（不计入重置）。追踪器首页显示最近一次重置、平均间隔、日期热图和全部公告原文链接，统计口径见<a href="${prefix}/about">关于页</a>。本站与 Anthropic 无隶属关系，也不读取个人账号配额。`, `Claude’s public events fall into three kinds: confirmed quota resets (counted here), banked grants (also counted, labeled separately), and limit-parameter adjustments (not counted as resets). The tracker homepage shows the latest reset, average interval, a date heatmap and links to every announcement. See the <a href="${prefix}/about">About page</a> for the counting rules. This site is unaffiliated with Anthropic and never reads personal account quota.`)}</p>`
    + faqBody(t('常见问题', 'Frequently asked questions'), faq);
  return {title, description, heading: title, body, graph: faqGraph(title, description, url, locale, faq)};
}

function topicContent(id, locale, url) {
  const en = locale === 'en';
  const t = (zh, english) => en ? english : zh;
  const month = archiveId(id);
  if (month) return archiveContent(month, locale, url);
  if (id === about) return aboutContent(locale, url);
  if (id === status) return statusContent(locale, url);
  if (id === 'guide/codex-reset-probability') return probabilityContent(locale, url);
  if (id === 'guide/agy-gemini-reset') return trackerGuideContent('agy', locale, url);
  if (id === 'guide/claude-code-reset') return trackerGuideContent('claude', locale, url);
  if (id.startsWith('guide/')) return guideContent(id.slice('guide/'.length), locale, url);
  // Timeline (id === timeline)
  const title = t('Codex 重置记录与日历 · 北京时间完整历史', 'Codex Usage Reset History · Full Timeline in Beijing Time');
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
module.exports = {topics, timeline, guide, guideSlugs, about, status, extraGuides, archiveId, archiveMonths, topicContent};
