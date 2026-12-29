#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {createHash} = require('node:crypto');
const { withServer } = require('./check-server');
const { checkPageAssets } = require('./verify-deployment');
const { esc } = require('../seo/html');

const routes = ['/', '/agy', '/claude', '/en/', '/en/agy', '/en/claude'];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function tags(html, name) {
  return Array.from(html.matchAll(new RegExp('<' + name + '\\b[^>]*>', 'gi')), match =>
    Object.fromEntries(Array.from(match[0].matchAll(/([\w:-]+)="([^"]*)"/g), ([, key, value]) => [key, value])));
}

function checkVisitScript(html, route) {
  assert.equal(tags(html, 'script').filter(tag => tag.src === '/_visit.js').length, 1, route);
  assert.ok(html.includes('<script defer src="/_visit.js" referrerpolicy="no-referrer"></script>'), route);
}

function checkTheme(meta, agy, claude) {
  const colors = Object.fromEntries(meta.filter(tag => tag.name === 'theme-color').map(tag => [tag.media, tag.content]));
  assert.deepEqual(colors, {
    '(prefers-color-scheme: light)': claude ? '#fff3eb' : agy ? '#fff8e9' : '#eef0ff',
    '(prefers-color-scheme: dark)': claude ? '#271d19' : agy ? '#211f19' : '#161626',
  });
}

function checkEnglish(html, route) {
  // Source text can be in any language, including on records awaiting translation.
  const chrome = html.replace(/<([a-z]+)\b[^>]*class="(?:quote|note-line|orig-text)"[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<a\b[^>]*\blang="zh-CN"[^>]*>简体中文<\/a>/g, '')
    .replace(/ data-status="[^"]*"/g, '');
  assert.doesNotMatch(chrome, /\p{Script=Han}/u, 'Chinese text on ' + route);
}

function checkLanguages(html, route) {
  const menu = html.match(/<details class="lang-menu">([\s\S]*?)<\/details>/)?.[1];
  assert.ok(menu, route + ' language menu');
  assert.equal(tags(menu, 'summary')[0]?.['aria-label'], route.startsWith('/en/') ? 'Choose language' : '选择语言');
  const trackerPage = routes.includes(route);
  const trackerPath = trackerPage ? route.split('/').at(-1) : '';
  for (const name of trackerPage ? ['lang-pop', 'footer-langs'] : ['lang-pop']) {
    const markup = name === 'lang-pop' ? menu : html;
    const nav = markup.match(new RegExp(`<nav class="${name}"[^>]*>([\\s\\S]*?)</nav>`))?.[1];
    const label = `${route} ${name}`;
    assert.ok(nav, label);
    const links = [...nav.matchAll(/<a\b[^>]*>([^<]*)<\/a>/g)].map(([anchor, text]) => ({
      ...tags(anchor, 'a')[0], text,
    }));
    assert.deepEqual(links.map(({href, hreflang, lang, text}) => [href, hreflang, lang, text]), [
      ['/' + trackerPath, 'zh-CN', 'zh-CN', '简体中文'],
      ['/en/' + trackerPath, 'en', 'en', 'English'],
    ], label);
    assert.deepEqual(links.filter(link => link['aria-current'] === 'page').map(link => link.href),
      trackerPage ? [route] : [], label);
  }
}

function checkPosts(html, items, en, route) {
  const cards = [...html.matchAll(/<(?:aside class="watch-card[^"]*"|li class="reset")[^>]*>([\s\S]*?)<\/(?:aside|li)>/g)];
  assert.equal(cards.length, items.length, route + ' notices and resets');
  return cards.map((card, i) => {
    const body = card[1], item = items[i], name = route + ' ' + (item.id || 'notice');
    const source = item.text || item.rule || '', sourceNote = item.note || item.limit_change || '';
    const text = (en ? item.text_en : item.text_zh) || source;
    const note = (en ? item.note_en : item.note_zh) || sourceNote;
    const quote = body.match(/<(blockquote|p) class="quote">([\s\S]*?)<\/\1>/);
    const noteLine = body.match(/<p class="note-line">([\s\S]*?)<\/p>/);
    assert.equal(quote?.[2], esc(text), name + ' verbatim post text');
    assert.equal(noteLine?.[1], note ? esc(note) : undefined, name + ' verbatim note');

    const details = body.match(/<details class="orig-toggle">([\s\S]*?)<\/details>/)?.[1];
    const originals = [];
    if (source && text !== source) originals.push(esc(source));
    if (sourceNote && note !== sourceNote) originals.push('<b>' + (en ? 'Original note' : '备注原文') + '</b> ' + esc(sourceNote));
    assert.equal(details !== undefined, originals.length > 0, name + ' original toggle only for translations');
    assert.deepEqual([...String(details || '').matchAll(/<p class="orig-text">([\s\S]*?)<\/p>/g)].map(m => m[1]),
      originals, name + ' verbatim originals');
    assert.equal(tags(details || '', 'time').length, 0, name + ' original timestamps untouched');

    const mentions = (item.mentioned_times || []).filter(m => typeof m?.iso === 'string' && Number.isFinite(Date.parse(m.iso)));
    const rows = [...body.matchAll(/<p\b(?=[^>]*\bclass="time-mentions")[^>]*>([\s\S]*?)<\/p>/g)];
    const noteCount = mentions.length ? 1 : 0;
    assert.equal(rows.length, noteCount, name + ' separate time paragraph');
    const spans = tags(body, 'span');
    for (const part of ['time-icon', 'time-values']) {
      assert.equal(spans.filter(span => span.class === part).length, noteCount, name + ' ' + part);
    }
    const clocks = tags(body, 'svg').filter(svg => svg.class?.split(/\s+/).includes('ico-clock'));
    assert.equal(clocks.length, noteCount, name + ' one clock per conversion note');
    const timeHtml = rows[0]?.[1] || '';
    const expected = mentions.map(m => m.iso);
    assert.deepEqual(tags(timeHtml, 'time').map(tag => tag.datetime), expected, name + ' each time appears in the line once');
    assert.deepEqual(tags(body, 'time').filter(tag => 'data-mention' in tag).map(tag => tag.datetime), expected,
      name + ' no converted times elsewhere');
    if (rows.length) {
      const lastCopy = noteLine || quote;
      assert.ok(body.slice(lastCopy.index + lastCopy[0].length).trimStart().startsWith(rows[0][0]), name + ' placement after the copy');
      assert.equal(tags(rows[0][0], 'p')[0].role, 'note', name + ' semantic conversion note');
      const icon = timeHtml.match(/<span class="time-icon">\s*(<svg\b[\s\S]*?<\/svg>)\s*<\/span>/);
      const values = timeHtml.match(/<span class="time-values">([\s\S]*?)<\/span>/);
      assert.ok(icon && values && icon.index < values.index, name + ' clock followed by time values');
      const graphics = tags(icon[1], 'svg');
      assert.equal(graphics.length, 1, name + ' one clock');
      assert.ok(graphics[0].class?.split(/\s+/).includes('ico-clock'), name + ' clock icon');
      assert.equal(graphics[0]['aria-hidden'], 'true', name + ' decorative icon hidden from assistive technology');
      assert.equal(timeHtml.replace(icon[0], '').replace(values[0], '').trim(), '', name + ' no extra content outside the values');
      const nonTime = values[1].replace(/<time\b[^>]*>[^<]*<\/time>/g, '').trim();
      assert.match(nonTime, /^[·\s]*$/, name + ' time values without source phrases or secondary labels');
    }
    return timeHtml;
  });
}

function checkTranslationFixtures(dir, origin) {
  // Render against isolated ledgers, including when the live archive has no enriched records.
  for (const folder of ['lib', 'seo', 'public/js', 'public/css']) {
    fs.cpSync(path.resolve(__dirname, '..', folder), path.join(dir, folder), {recursive:true});
  }
  fs.mkdirSync(path.join(dir, 'data'));
  const write = (name, data) => fs.writeFileSync(path.join(dir, 'data', name), JSON.stringify(data));
  const at = '2025-12-31T18:00:00Z', url = 'https://x.com/example/status/1';
  const start = '2026-01-01T03:00:00Z', end = '2026-01-02T03:00:00Z';
  const winter = '2026-01-03T00:00:00Z', summer = '2026-07-03T23:00:00Z';
  const quote = 'Global reset tomorrow around 4pm PST.\n<All plans> & "Plus".';
  const zh = ' 明天下午 4 点左右（PST）将进行全球重置。\n<所有套餐> & “Plus”。 ';
  const mentioned_times = [
    {field:'text', raw:'tomorrow around 4pm PST', span_zh:'明天下午 4 点左右（PST）', span_en:'tomorrow around 4pm PST', iso:winter},
    {raw:'historic range', label_en:'Old window label', label_zh:'旧时间标签', iso:start, end_iso:end, precision:'day'},
    {raw:'bad instant', iso:'invalid'},
  ];
  const notice = '明天下午四点会重置。', noticeEn = 'Reset tomorrow at 4pm PT.';
  const noticeTimes = [{field:null, raw:'下午四点', label_en:'4pm PT', span_en:null, span_zh:null, iso:summer}];
  const record = {id:'r', text:quote, text_zh:zh, mentioned_times};
  const signal = {text:notice, text_en:noticeEn, mentioned_times:noticeTimes};
  const agyRecord = {...record, trigger:'celebration', announced_at:at, source:{author:'example', url},
    note:'请在午夜前查看。', note_en:'Read before midnight. <A & B>', mentioned_times:[...mentioned_times,
      {field:'note', raw:'午夜前', label_en:'before midnight', iso:'2026-01-02T08:00:00Z'}]};
  const watch = {rule:notice, text_en:noticeEn, note:'Watch again tomorrow.', note_zh:'明天再看。', mentioned_times:noticeTimes};
  write('ledger.json', {events:[
    {id:'r', at, state:'confirmed', kind:'reset', quote, quote_zh:zh, source_url:url, mentioned_times},
    {id:'s', at:start, state:'announced', kind:'reset', quote:notice, quote_en:noticeEn, source_url:url, mentioned_times:noticeTimes},
  ]});
  write('meta.json', {});
  write('agy-ledger.json', {resets:[agyRecord], active_watch:watch});
  const { renderDocument, renderTopic, sitemapXml } = require(path.join(dir, 'seo/render'));
  const archive = renderTopic({origin, page:'archive/2026-01', locale:'en'});
  assert.match(archive, /January 2026 .*confirmed global resets: 1, banked grants: 0, pending global resets: 1/);
  assert.ok(archive.includes('Jan 1, 2026, 2:00 AM</time> (UTC+8) · 2025-12-31 18:00 UTC'));
  assert.ok(archive.includes('id="event-r"') && archive.includes('href="/en/timeline#latest"'));
  const map = sitemapXml(origin, {agy:'2031-02-13', claude:'2031-02-15'});
  for (const [slug, day] of [['agy-gemini-reset','2031-02-13'], ['claude-code-reset','2031-02-15'],
    ['codex-reset-probability','2031-02-15'], ['reset-api','2026-12-29'], ['codex-5-hour-limit','2026-12-29'], ['codex-http-429','2026-12-29']]) {
    for (const prefix of ['', '/en']) assert.ok(map.includes(`<loc>${origin}${prefix}/guide/${slug}</loc><lastmod>${day}</lastmod>`));
  }
  assert.ok(map.includes(`<loc>${origin}/archive/2026-01</loc><lastmod>2026-12-29</lastmod>`));
  const timeline = renderTopic({origin, page:'timeline', locale:'en'});
  const summary = timeline.split('id="latest"')[1].split('</table>')[0];
  assert.match(summary, /href="#event-r">Confirmed global reset/);
  assert.match(summary, /href="#event-s">Pending reset announcement/);
  assert.doesNotMatch(summary, /Banked reset record/);
  assert.match(summary, /recorded on Jan 1, 2026, 2:00 AM .*exact reset time is unknown/);
  assert.ok(summary.includes('2025-12-31 18:00') && summary.includes('Jan 1, 2026, 2:00 AM'));
  for (const route of routes.filter(route => !route.endsWith('/claude'))) {
    const en = route.startsWith('/en/'), agy = route.endsWith('/agy'), tracker = agy ? 'agy' : 'codex';
    const html = renderDocument({origin, tracker, locale:en ? 'en' : 'zh-CN', now:Date.UTC(2026, 0, 4)});
    if (agy) assert.ok(html.includes(`<span class="tag">${en ? 'Celebration' : '庆祝活动'}</span>`));
    const rows = checkPosts(html, agy ? [watch, agyRecord] : [signal, record], en, route + ' fixtures');
    const values = rows.map(row => [...row.matchAll(/<time\b[^>]*>([^<]*)<\/time>/g)].map(match => match[1]));
    assert.deepEqual(values[0], [en ? '4:00 PM PDT on Jul 3' : '美国太平洋时间 7月3日下午4点']);
    const expected = en ? ['Around 4:00 PM PST on Jan 2', 'Between Dec 31, 2025 and Jan 1 (Pacific time)']
      : ['美国太平洋时间 1月2日下午4点左右', '美国太平洋时间 2025年12月31日至1月1日'];
    if (agy) expected.push(en ? 'Before 12:00 AM PST on Jan 2' : '美国太平洋时间 1月2日凌晨0点前');
    assert.deepEqual(values[1], expected);
    assert.doesNotMatch(html, /<All plans>|<所有套餐>|<A & B>/, 'escape source and translation markup');
    const outsideCopy = html.split('</head>')[1].replace(/<([a-z]+)\b[^>]*class="(?:quote|note-line|orig-text)"[^>]*>[\s\S]*?<\/\1>/g, '');
    assert.doesNotMatch(outsideCopy, /historic range|Old window label|旧时间标签|4pm PST|下午四点/, 'no duplicate extracted phrases or labels');
    if (en) checkEnglish(html, route);
  }
  write('agy-ledger.json', {resets:[], scheduled_reset:{text:'Legacy notice'}, active_watch:null});
  const empty = renderDocument({origin, tracker:'agy', locale:'zh-CN'});
  assert.match(empty, /暂无已确认的重置公告/);
  checkPosts(empty, [{text:'Legacy notice'}], false, '/agy legacy');
  assert.match(empty, /暂无可核对的 Antigravity Gemini/);
  assert.doesNotMatch(empty, /1970|temporalCoverage/);
  write('claude-ledger.json', {resets:[{id:'b', kind:'banked', source:{url, author:'example'}, text:'A grant',
    announced_at:at, usable_until:end, plans:['Pro & <Team>']}]});
  const grant = renderDocument({origin, tracker:'claude', locale:'en'});
  assert.match(grant, /banked grant on Jan 1, 2026, 2:00 AM \(UTC\+8\)/);
  assert.match(grant, /Latest Claude Code banked grant announcement/);
  assert.ok(grant.includes('Pro &amp; &lt;Team&gt;'));
  assert.doesNotMatch(grant, /<Team>/);
  const grantGuide = renderTopic({origin, page:'guide/claude-code-reset', locale:'en'});
  assert.ok(grantGuide.includes('Jan 2, 2026, 11:00 AM (UTC+8)'));
  const frequency = renderTopic({origin, page:'guide/codex-reset-probability', locale:'en'});
  assert.doesNotMatch(frequency, /—%|null%|NaN/);
  assert.match(frequency, /no complete Codex reset intervals/);

  // A later grant or preview must not supersede a confirmed global reset.
  // UTC dates can agree even when the two instants fall on different Beijing days.
  const observed = {id:'obs', kind:'reset', state:'confirmed', quote, source_url:url,
    at:start, announced_at:'2026-01-01T15:55:00Z', observed_at:'2026-01-01T16:05:00Z'};
  const same = {...observed, id:'same', announced_at:at, observed_at:start};
  const bank = {...observed, id:'grant', kind:'banked', at:end, quote_source_url:url+'2'};
  const preview = {...observed, id:'pending', state:'preview', at:winter, source_url:'javascript:alert(1)'};
  const zones = locale => renderTopic({origin, page:'time-zones', locale});
  const fixtureTopic = locale => renderTopic({origin, page:'timeline', locale});
  const fixtureHome = locale => renderDocument({origin, tracker:'codex', locale});
  write('ledger.json', {events:[preview, bank, observed, same], updated_at:winter});
  const observedTimeline = fixtureTopic('en');
  for (const [locale, prefix] of [['zh-CN',''], ['en','/en']]) {
    const html = fixtureTopic(locale);
    assert.ok(html.includes(`href="${prefix}/time-zones"`));
    const comparison = zones(locale);
    assert.ok(comparison.includes(`href="${prefix}/timeline#event-obs"`));
    assert.ok(comparison.includes(`href="${url}"`));
    assert.ok(comparison.includes(prefix ? '1 of 2 confirmed' : '2 条同时有公告与观测时间的已确认 Codex 全局重置记录中，1 条跨日'));
    // A different live ledger must not change the dated, reproducible sample.
    const [live, snapshot] = comparison.split('<h2 id="snapshot-2026-12-29">');
    assert.ok(live.includes('/timeline.csv') && !live.includes('CodexReset 2026-12-29'));
    assert.match(snapshot, prefix ? /11 confirmed.*CodexReset snapshot dated 2026-12-29.*6 records in Beijing and 4 in New York/ :
      /CodexReset 2026-12-29.*11 条.*北京时间有 6 条跨日，按纽约时间有 4 条跨日/);
    assert.ok(snapshot.includes('<code>timeline.csv</code>'));
    assert.ok(snapshot.includes('href="https://codex-reset.com/api/timeline"'));
    assert.doesNotMatch(comparison, /javascript:|event-pending|event-grant/);
    assert.ok(html.includes(`href="${prefix}/guide/reset-api#resets"`));
    assert.ok(html.includes('href="/feed.xml"'));
    const coverage = renderTopic({origin, page:'status', locale});
    assert.ok(coverage.includes('id="codex-coverage"'));
    assert.ok(coverage.includes(`href="${prefix}/timeline#announcement-gap"`));
    assert.ok(coverage.includes(`href="${prefix}/timeline#event-obs"`));
    assert.ok(coverage.includes(locale === 'en' ? 'for 1 of those 2' : '有 1 条跨日'));
  }
  const overview = observedTimeline.split('id="latest"')[1].split('id="announcement-gap"')[0];
  assert.ok(overview.includes('observed on Jan 2, 2026, 12:05 AM (UTC+8)'));
  assert.ok(overview.includes('Ledger synced at 2026-01-03 00:00 UTC'));
  assert.ok(overview.includes('href="https://chatgpt.com/codex/settings/usage"'));
  assert.ok(overview.includes('href="#event-grant"') && overview.includes('href="#event-pending"'));
  assert.ok(overview.includes('href="' + url + '2"') && !observedTimeline.includes('javascript:'));
  const graph = JSON.parse(observedTimeline.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1])['@graph'];
  assert.deepEqual(graph.find(node => node['@type'] === 'Dataset').citation, [url, url+'2']);
  assert.ok(observedTimeline.includes('Of 2 confirmed global reset records with both timestamps, 1 had different'));
  assert.ok(observedTimeline.includes('href="#event-obs">obs</a> was announced on Jan 1, 2026, 11:55 PM'));
  assert.ok(fixtureTopic('zh-CN').includes('有 1 条跨日'));
  assert.ok(fixtureHome('zh-CN').includes('观测时间为北京时间 2026年1月2日 00:05'));
  assert.ok(fixtureHome('en').includes('observed on Jan 2, 2026, 12:05 AM (UTC+8)'));
  write('ledger.json', {events:[{...observed, effective_at:'2026-01-01T16:02:00Z'}]});
  for (const page of [fixtureHome('en'), fixtureTopic('en')]) assert.ok(page.includes('took effect on Jan 2, 2026, 12:02 AM'));
  assert.ok(fixtureTopic('en').includes('observed on Jan 2, 2026, 12:05 AM (both UTC+8)'));
  // Midnight in New York and Los Angeles shifts one hour in summer.
  const pair = (id, date, hour) => ({...observed, id, at:date + 'T12:00:00Z',
    announced_at:date + 'T0' + (hour - 1) + ':59:00Z', observed_at:date + 'T0' + hour + ':01:00Z'});
  for (const [date, count] of [['2026-01-01', 0], ['2026-07-01', 1]]) {
    write('ledger.json', {events:[pair('ny', date, 4), pair('la', date, 7),
      {...same, observed_at:null, effective_at:start}, bank, preview]});
    const page = zones('en');
    assert.ok(page.includes('3 confirmed global reset records. We excluded 1 for missing timestamps'));
    assert.deepEqual([...page.matchAll(/<td>(\d+) \/ 2<\/td>/g)].map(m => Number(m[1])), [0,0,0,count,count]);
  }
  write('ledger.json', {events:[preview, bank]});
  assert.ok(fixtureTopic('en').includes('No confirmed Codex global reset is on file'));
  assert.ok(fixtureHome('en').includes('No OpenAI Codex quota reset is on file'));
  write('ledger.json', {events:[]});
  assert.doesNotMatch(fixtureTopic('en'), /Ledger synced|1970|temporalCoverage|"citation"|<table>|NaN|undefined/);
  assert.ok(fixtureTopic('zh-CN').includes('无法比较日期'));
  assert.doesNotMatch(zones('en'), /<table>|0 of 0|1970|NaN|undefined/);
  assert.ok(zones('zh-CN').includes('暂无同时有公告与观测时间'));
  const emptyStatus = renderTopic({origin, page:'status', locale:'en'});
  assert.ok(emptyStatus.includes('A date comparison is unavailable.'));
  assert.doesNotMatch(emptyStatus, /#event-|1970|NaN|undefined/);
  for (const prefix of ['', '/en']) {
    const map = sitemapXml(origin, {codex:'2031-02-17', agy:'2031-02-18'});
    for (const pathname of ['/', '/timeline']) {
      assert.ok(map.includes(`<loc>${origin}${prefix}${pathname}</loc><lastmod>2031-02-17</lastmod>`));
    }
  }

  const {format} = require(path.join(dir, 'public/js/post-text'));
  const legacy = {text:'4pm PST or 4pm PST? <x> & "y"', text_zh:' 下午 4 点还是下午 4 点（PST）？<甲> & 乙 ',
    note:'Tomorrow.', mentioned_times:[{raw:'4pm PST', iso:winter}, noticeTimes[0], null, {iso:'invalid'}, {iso:0}]};
  for (const lang of ['en', 'zh-CN']) {
    const post = format(legacy, lang, m => m.iso);
    assert.equal(post.text, lang === 'en' ? legacy.text : legacy.text_zh, 'plain unescaped selected text');
    assert.equal(post.note, legacy.note, 'untouched untranslated note');
    assert.equal(post.originalText, lang === 'en' ? '' : legacy.text);
    assert.equal(post.originalNote, '');
    assert.deepEqual(post.extra, [winter, summer], 'old and ambiguous mentions remain on the time line');
  }
}

function checkLegacyHistory() {
  const caption = {dataset:{pt:'Pacific time', local:'Local time'}, textContent:'Pacific time'};
  const months = {}, cells = {innerHTML:'server-rendered heatmap'};
  const history = {dataset:{zone:'America/Los_Angeles', today:'2026-12-06'},
    querySelector: selector => ({'.caption':caption, '.heat-months':months, '.heat':cells})[selector]};
  const posted = {dateTime:'2026-12-06T03:00:00Z'};
  const list = {querySelectorAll: selector => {
    assert.equal(selector, '.reset');
    return [{dataset:{}, querySelector: selector => selector === '.when time' ? posted : null}];
  }};
  const context = vm.createContext({document:{documentElement:{lang:'en'},
    querySelector: selector => ({'.history':history, '.log-list':list})[selector]}});
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/js/history.js'), 'utf8'), context);
  vm.runInContext('ResetHistory.refresh("UTC", Date.parse("2026-12-06T12:00:00Z"))', context);
  assert.match(cells.innerHTML, /December 6, 2026 · 1 reset/);
  vm.runInContext('ResetHistory.refresh("America/Los_Angeles", Date.parse("2026-12-06T12:00:00Z"))', context);
  assert.match(cells.innerHTML, /December 5, 2026 · 1 reset/);
  assert.equal((cells.innerHTML.match(/class="d r"/g) || []).length, 1);
}

function checkBlockedRefreshStorage() {
  const updates = [], original = 'https://example.com/en/?locale=en#log';
  const location = {href:original, replace: href => updates.push(href)};
  const history = {state:null, replaceState(state, _title, url) { this.state = state; location.href = url.href; }};
  const context = vm.createContext({URL, location, history,
    sessionStorage:{getItem() { throw new Error('blocked'); }}});
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/js/page-refresh.js'), 'utf8'), context);
  const target = 'd'.repeat(16);
  vm.runInContext(`resetPageRefresh('codex')('${target}')`, context);
  assert.equal(updates.length, 1);
  location.href = updates[0];
  vm.runInContext(`resetPageRefresh('codex')('${target}')`, context);
  assert.equal(location.href, original);
  assert.equal(updates.length, 1, 'a stale page can clean its address and keep the refresh guard with blocked storage');
  vm.runInContext(`resetPageRefresh('codex')('${target}')`, context);
  assert.equal(updates.length, 1, 'the cleaned history entry retains the guard');
}

function checkFluidAvailability() {
  const source = fs.readFileSync(path.join(__dirname, '../public/js/fluid-cursor.js'), 'utf8');
  for (const [fine, reduced, attempts] of [[false, false, []], [true, true, []], [true, false, ['webgl2', 'webgl']]]) {
    const requested = [];
    vm.runInNewContext(source, {
      document: {
        documentElement: {dataset: {tracker: 'codex'}}, hidden: false,
        createElement: () => ({getContext: type => { requested.push(type); return null; }}),
        addEventListener() {},
      },
      window: {addEventListener() {}},
      matchMedia: query => ({matches: query === '(pointer: fine)' ? fine : reduced, addEventListener() {}}),
      requestAnimationFrame() { assert.fail('Fluid animation should stay off'); },
    });
    assert.deepEqual(requested, attempts);
  }
}

function checkFluidFailures() {
  const source = fs.readFileSync(path.join(__dirname, '../public/js/fluid-cursor.js'), 'utf8');
  for (const fault of ['webgl2-size', 'null-framebuffer', 'null-texture', 'lost-on-resize']) {
    const requests = [], windowEvents = new Map(), frames = new Map();
    let nextFrame = 0, loseOnResize = false;
    const move = () => windowEvents.get('pointermove')({
      pointerType: 'mouse', clientX: 20, clientY: 20, timeStamp: 100,
    });
    const tick = () => {
      assert.equal(frames.size, 1, fault);
      const [[id, callback]] = frames;
      frames.delete(id);
      callback(116);
    };
    function createCanvas() {
      const listeners = new Map();
      const canvas = {
        listeners, clientWidth: 800, clientHeight: 600,
        setAttribute() {},
        addEventListener: (type, fn) => listeners.set(type, fn),
        removeEventListener: type => listeners.delete(type),
        remove() { this.attached = false; },
        getContext(type) {
          this.type = type;
          requests.push(this);
          return gl;
        },
      };
      const textures = new Set(), framebuffers = new Set();
      let framebuffer, width, sizedTargets = 0;
      const gl = {
        canvas, textures, framebuffers, draws: 0, defaultBinds: 0, lost: false, FRAMEBUFFER_COMPLETE: 1,
        isContextLost: () => gl.lost,
        getExtension: name => name === 'WEBGL_lose_context'
          ? {loseContext() { gl.released = true; }} : {HALF_FLOAT_OES: 1},
        getParameter: () => 4096,
        getShaderPrecisionFormat: () => ({precision: 1}),
        getShaderParameter: () => true,
        ACTIVE_UNIFORMS: 'ACTIVE_UNIFORMS',
        getProgramParameter: (_program, key) => key === gl.ACTIVE_UNIFORMS ? 0 : true,
        createShader: () => ({}),
        createProgram: () => ({}),
        createBuffer: () => ({}),
        createTexture() {
          if (fault === 'null-texture') return null;
          const texture = {};
          textures.add(texture);
          return texture;
        },
        deleteTexture: texture => textures.delete(texture),
        createFramebuffer() {
          if (fault === 'null-framebuffer') return null;
          const target = {};
          framebuffers.add(target);
          return target;
        },
        deleteFramebuffer: target => framebuffers.delete(target),
        bindFramebuffer(_kind, target) {
          framebuffer = target;
          if (target === null) gl.defaultBinds++;
        },
        texImage2D(_kind, _level, _internalFormat, w) { width = w; },
        checkFramebufferStatus() {
          assert.ok(framebuffers.has(framebuffer), 'checks only an allocated framebuffer');
          if (width > 4) {
            assert.ok(canvas.attached, 'real-sized targets use a laid-out canvas');
            if (loseOnResize) {
              gl.lost = true;
              return 0;
            }
            if (++sizedTargets === 2 && fault === 'webgl2-size' && canvas.type === 'webgl2') return 0;
          }
          return gl.FRAMEBUFFER_COMPLETE;
        },
        drawArrays() { gl.draws++; },
      };
      for (const method of ['activeTexture', 'attachShader', 'bindAttribLocation', 'bindBuffer', 'bindTexture',
        'bufferData', 'clear', 'clearColor', 'compileShader', 'deleteBuffer', 'deleteProgram', 'deleteShader',
        'enableVertexAttribArray', 'framebufferTexture2D', 'linkProgram', 'shaderSource', 'texParameteri',
        'uniform1f', 'uniform1i', 'uniform2f', 'uniform4f', 'useProgram', 'vertexAttribPointer', 'viewport']) {
        gl[method] = () => {};
      }
      canvas.gl = gl;
      return canvas;
    }
    vm.runInNewContext(source, {
      document: {
        documentElement: {dataset: {tracker: 'codex'}}, hidden: false,
        createElement: createCanvas, addEventListener() {},
        body: {prepend(canvas) { canvas.attached = true; }},
      },
      window: {addEventListener: (type, fn) => windowEvents.set(type, fn)},
      matchMedia: query => ({matches: query === '(pointer: fine)', addEventListener() {}}),
      performance: {now: () => 100},
      requestAnimationFrame(callback) { frames.set(++nextFrame, callback); return nextFrame; },
      cancelAnimationFrame: id => frames.delete(id),
    });
    assert.deepEqual(requests.map(canvas => canvas.type), fault === 'lost-on-resize' ? ['webgl2'] : ['webgl2', 'webgl'], fault);
    if (fault !== 'lost-on-resize') {
      const failed = fault === 'webgl2-size' ? requests.slice(0, 1) : requests;
      for (const canvas of failed) {
        assert.equal(canvas.gl.draws, 0, fault);
        assert.equal(canvas.gl.defaultBinds, 0, fault);
        assert.equal(canvas.gl.textures.size, 0, fault);
        assert.equal(canvas.gl.framebuffers.size, 0, fault);
        assert.ok(canvas.gl.released && !canvas.attached, fault);
      }
    }
    move();
    if (fault.startsWith('null-')) {
      assert.equal(frames.size, 0, fault);
      continue;
    }
    const canvas = requests.at(-1);
    if (fault === 'lost-on-resize') {
      loseOnResize = true;
      canvas.clientWidth = 1000;
      tick();
      assert.equal(canvas.gl.draws, 0);
      assert.equal(frames.size, 0);
      assert.ok(canvas.attached);
      let prevented = false;
      canvas.listeners.get('webglcontextlost')({preventDefault() { prevented = true; }});
      assert.ok(prevented);
      loseOnResize = canvas.gl.lost = false;
      canvas.listeners.get('webglcontextrestored')();
      assert.equal(canvas.hidden, false);
    }
    if (fault === 'lost-on-resize') move();
    tick();
    assert.ok(canvas.gl.draws > 0, fault);
  }
}

async function checkSeo(base, stateDir) {
  async function read(route, type, status = 200) {
    const res = await fetch(base + route, { redirect: 'manual' });
    assert.equal(res.status, status, route);
    assert.match(res.headers.get('content-type'), type, route);
    return res.text();
  }
  const publicDir = path.join(__dirname, '../public');
  const files = Object.fromEntries(['css/style.css', ...fs.readdirSync(path.join(publicDir, 'js'))
    .filter(name => name.endsWith('.js')).map(name => 'js/' + name)].map(file =>
    ['public/' + file, digest(fs.readFileSync(path.join(publicDir, file)))]));
  const titles = new Set(), descriptions = new Set();
  for (const route of routes) {
    const html = await read(route, /text\/html/);
    checkVisitScript(html, route);
    const agy = route.endsWith('/agy'), claude = route.endsWith('/claude'), en = route.startsWith('/en/');
    const lang = en ? 'en' : 'zh-CN', tracker = claude ? 'claude' : agy ? 'agy' : 'codex';
    const head = html.split('</head>')[0];
    const [root] = tags(html, 'html');
    assert.equal(root.lang, lang);
    assert.equal(root['data-tracker'], tracker);
    const { data } = await fetch(base + '/api/v1/status?tracker=' + tracker).then(res => res.json());
    assert.match(data.content_version, /^[a-f0-9]{64}$/);
    assert.equal(root['data-status'], data.content_version);
    assert.equal(root['data-latest-id'], data.latest_reset?.id || '');
    for (const query of ['?_cv=' + data.content_version.slice(0, 16), '?_verify_release=fixture']) {
      const bypass = await fetch(base + route + query, {redirect:'manual'});
      assert.equal(bypass.status, 200);
      assert.equal(bypass.headers.get('cache-control'), 'private, no-store');
      assert.equal(bypass.headers.get('cloudflare-cdn-cache-control'), 'no-store');
      const fresh = await bypass.text();
      assert.equal(tags(fresh, 'html')[0]['data-status'], data.content_version);
      assert.equal(tags(fresh, 'link').find(link => link.rel === 'canonical')?.href, base + route);
    }
    assert.equal(tags(html, 'h1').length, 1, route);
    assert.match(html, new RegExp('<h1[^>]*>' + (claude ? 'Claude' : agy ? 'AGY' : 'Codex') + ' Resets</h1>'));
    checkLanguages(html, route);
    const nav = html.match(/<nav\b[^>]*class="tracker-switch"[^>]*>([\s\S]*?)<\/nav>/)?.[1];
    assert.ok(nav, route + ' tracker switch');
    assert.equal(tags(nav, 'a').filter(a => a['data-visit'] === 'tracker').length, 2, route);
    for (const action of ['history', 'language', 'subscribe']) assert.ok(html.includes(`data-visit="${action}"`), route);
    assert.equal(tags(html, 'img').find(img => img.class === 'brand-mark')?.src, '/icon-' + tracker + '.svg');
    assert.deepEqual(tags(nav, 'a').filter(link => link['aria-current'] === 'page').map(link => link.href), [route]);
    const icons = tags(nav, 'img').map(img => img.src);
    for (const icon of ['/icon-codex.svg', '/icon-agy.svg', '/icon-claude.svg']) assert.ok(icons.includes(icon), route + ' ' + icon);
    assert.doesNotMatch(html, /codex-reset\.com/);

    const title = head.match(/<title>([^<]+)<\/title>/)?.[1];
    assert.ok(title?.trim() && !titles.has(title), 'unique title for ' + route);
    if (tracker === 'codex') assert.ok(title.includes(en ? 'Codex Reset Tracker' : 'Codex 额度重置追踪'));
    titles.add(title);
    const metaTags = tags(head, 'meta');
    checkTheme(metaTags, agy, claude);
    const meta = Object.fromEntries(metaTags.map(tag => [tag.name || tag.property, tag.content]));
    assert.ok(meta.description?.trim());
    assert.equal(meta.robots, 'index, follow, max-image-preview:large');
    assert.equal(meta['google-site-verification'], '_vSYq_Jfd8ZiwFzUo5Rf5L4lDRx02HPa-CXh8U44Fj4');
    for (const name of ['og:title', 'og:description', 'og:image', 'twitter:card']) assert.ok(meta[name], name);
    for (const prefix of ['og', 'twitter']) {
      assert.equal(meta[prefix + ':title'], title);
      assert.equal(meta[prefix + ':description'], meta.description);
    }
    for (const term of claude ? ['Claude Code'] : agy ? ['Antigravity','Gemini'] : ['OpenAI','Codex']) {
      assert.ok(title.includes(term) && meta.description.includes(term), route + ' ' + term);
    }
    for (const slug of ['/timeline','/time-zones','/guide/codex-5-hour-limit','/guide/reset-api']) {
      assert.ok(tags(html, 'a').some(link => link.href === (en ? '/en' : '') + slug));
    }
    assert.equal(meta['og:url'], base + route);
    const name = claude ? 'Claude Resets' : agy ? 'AGY Resets' : 'Codex Resets', assets = tracker === 'codex' ? '' : '/' + tracker;
    for (const key of ['og:site_name', 'application-name', 'apple-mobile-web-app-title']) assert.equal(meta[key], name);
    for (const key of ['og:image', 'twitter:image']) assert.equal(meta[key], base + assets + '/icon-512.png');

    const links = tags(head, 'link');
    assert.ok(links.some(link => link.rel === 'icon' && link.href === assets + '/favicon.ico'));
    assert.ok(links.some(link => link.rel === 'icon' && link.href === '/icon-' + tracker + '.svg' && link.type === 'image/svg+xml'));
    assert.ok(links.some(link => link.rel === 'apple-touch-icon' && link.href === assets + '/apple-touch-icon.png'));
    assert.ok(links.some(link => link.rel === 'mask-icon' && link.href === assets + '/safari-pinned-tab.svg' && link.color === (claude ? '#a7472e' : agy ? '#137454' : '#5152ce')));
    const manifest = JSON.parse(await read(links.find(link => link.rel === 'manifest').href, /application\/manifest\+json/));
    assert.equal(manifest.name, name);
    assert.equal(manifest.id, assets || '/');
    assert.equal(manifest.start_url, route);
    assert.equal(manifest.lang, lang);
    assert.equal(manifest.theme_color, metaTags.find(tag => tag.name === 'theme-color' && tag.media.includes('light')).content);
    assert.deepEqual(manifest.icons.map(icon => icon.src), [assets + '/icon-192.png', assets + '/icon-512.png']);
    for (const asset of [...manifest.icons.map(icon => icon.src), assets + '/apple-touch-icon.png', assets + '/favicon.ico', assets + '/safari-pinned-tab.svg']) {
      const res = await fetch(base + asset, {method: 'HEAD'});
      assert.equal(res.status, 200, asset);
      assert.match(res.headers.get('content-type'), /^image\//, asset);
    }
    assert.deepEqual(links.filter(link => link.rel === 'canonical').map(link => link.href), [base + route]);
    const alternates = links.filter(link => link.rel === 'alternate');
    const zh = assets || '/', english = '/en' + zh;
    for (const [locale, target] of [['zh-CN', zh], ['en', english], ['x-default', zh]]) {
      assert.equal(alternates.find(link => link.hreflang === locale)?.href, base + target);
    }
    const feed = alternates.find(link => link.type === 'application/rss+xml');
    assert.ok(feed);
    assert.equal(new URL(feed.href, base).href, base + assets + '/feed.xml');
    assert.ok(links.some(link => link.rel === 'preload' && link.href === '/fonts/baloo2.woff2'));
    for (const asset of checkPageAssets(html, base + route, files)) {
      const res = await fetch(base + asset);
      assert.equal(res.status, 200, asset);
      assert.match(res.headers.get('content-type'), asset.startsWith('/css/') ? /text\/css/ : /javascript/);
      assert.equal(digest(Buffer.from(await res.arrayBuffer())), files['public' + asset.split('?')[0]], asset);
    }
    const structured = Array.from(head.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g),
      match => JSON.parse(match[1]));
    assert.ok(structured.some(data => [data, ...(data['@graph'] || [])].some(node => node['@type'] === 'WebSite')));

    const dataset = structured.flatMap(item => item['@graph'] || [item]).find(node => node['@type'] === 'Dataset');
    assert.equal(dataset.url, base + route);
    assert.equal(dataset.inLanguage, lang);
    assert.equal(dataset.name, title);
    assert.equal(esc(dataset.description), meta.description);
    assert.ok(html.includes(`<p class="explainer">${meta.description} `), route + ' visible answer');
    assert.ok(!descriptions.has(meta.description), route + ' unique description');
    descriptions.add(meta.description);
    if (data.latest_reset) {
      assert.equal(dataset.citation, data.latest_reset.url);
      assert.ok(dataset.temporalCoverage.endsWith(data.stats.last_reset_at));
      assert.ok(meta.description.includes(en ? 'UTC+8' : '北京时间'));
      assert.ok(html.split('<div class="toolbar">')[0].includes(`href="${esc(data.latest_reset.url)}"`));
    }
    assert.ok(dataset.description.length >= 50 && dataset.description.length <= 5000);
    assert.equal(dataset.distribution.contentUrl, base + '/api/v1/resets?tracker=' + tracker);
    assert.match(html, en ? /Reset history/i : /重置历史/);
    assert.match(html, en ? /Reset announcements/i : /重置公告/);
    assert.ok(tags(html, 'a').some(link => link.href === '/api/v1/status?tracker=' + tracker));
    if (agy) assert.match(html, /<footer\b[\s\S]*?href="https:\/\/agyresets\.com\/"[^>]*>AGY Resets<\/a>/);
    if (en) checkEnglish(html, route);
    const resets = JSON.parse(await read('/api/v1/resets?tracker=' + tracker, /application\/json/)).data;
    checkPosts(html, [data.scheduled_reset || data.active_watch, ...resets].filter(Boolean), en, route);
  }
  checkTranslationFixtures(stateDir, base);
  checkLegacyHistory();
  checkBlockedRefreshStorage();
  checkFluidAvailability();
  checkFluidFailures();

  assert.ok((await read('/robots.txt', /text\/plain/)).includes('Sitemap: ' + base + '/sitemap.xml'));
  const {topics: topicIds, archiveMonths} = require('../seo/topics');
  const topicPaths = topicIds.map(id => '/' + id);
  const archivePaths = archiveMonths().map(({id}) => '/archive/' + id);
  const topicRoutes = [...topicPaths, ...archivePaths].flatMap(path => [path,'/en' + path]);
  const history = JSON.parse(await read('/api/timeline', /json/)).events;
  for (const route of topicRoutes) {
    const html = await read(route, /html/);
    checkVisitScript(html, route);
    const links = tags(html,'link');
    const slug = route.replace(/^\/en\//, '/');
    const prefix = route.startsWith('/en/') ? '/en' : '';
    if (slug === '/about' || slug === '/time-zones' || slug === '/reset-deadlines') {
      const content = html.split('<article class="plain">')[1].split('</article>')[0];
      for (const signal of ['@thsottiaux', 'codex-reset.com', prefix ? 'sync observation times' : '观测时间同步自',
        prefix ? 'unofficial project' : '非官方项目']) assert.ok(content.includes(signal), route);
    }
    if (slug === '/about') for (const signal of ['DNT', 'GPC', 'Nginx']) assert.ok(html.includes(signal), route);
    assert.equal(links.find(l => l.rel === 'canonical').href, base + route);
    for (const [lang, target] of [['en','/en' + slug],['zh-CN',slug],['x-default',slug]]) {
      assert.equal(links.find(l => l.hreflang === lang)?.href, base + target);
    }
    for (const path of ['/','/agy','/claude','/timeline','/guide/codex-5-hour-limit','/guide/reset-api']) {
      assert.ok(tags(html,'a').some(a => a.href === prefix + path));
    }
    if (slug === '/guide/agy-gemini-reset' || slug === '/guide/claude-code-reset') {
      const article = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/)[1];
      assert.ok(tags(article, 'a').some(link => link.href === prefix + '/about'), route + ' About link');
    }
    const title = html.match(/<title>([^<]+)<\/title>/)[1];
    const meta = Object.fromEntries(tags(html,'meta').map(tag => [tag.name || tag.property, tag.content]));
    for (const network of ['og','twitter']) {
      assert.equal(meta[network + ':title'], title);
      assert.equal(meta[network + ':description'], meta.description);
    }
    assert.ok(!titles.has(title));
    titles.add(title);
    const graph = JSON.parse(html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1])['@graph'];
    assert.ok(graph.some(node => node['@type'] === 'BreadcrumbList'));
    assert.ok(!descriptions.has(meta.description), route + ' unique description');
    descriptions.add(meta.description);
    const lead = html.match(/<\/h1><p>(.*?)<\/p>/s)?.[1];
    if (slug === '/time-zones') {
      assert.ok(lead.startsWith(meta.description + ' <a href="/timeline.csv"'));
      assert.ok(lead.includes('cross_day_beijing') && lead.includes(prefix ? 'blank' : '空白'));
    } else assert.equal(lead, meta.description, route + ' visible answer');
    assert.equal(html.split(`<p>${lead}</p>`).length - 1, 1, route + ' single lead');
    for (const node of graph.filter(node => node.description)) assert.equal(esc(node.description), meta.description);
    if (slug === '/guide/reset-api') {
      assert.equal(meta.robots, 'index, follow, max-image-preview:large');
      const article = html.split('</article>')[0].split('<article class="plain">')[1];
      for (const id of ['access','status','resets']) assert.ok(article.includes(`<h2 id="${id}">`), route);
      assert.ok(article.includes(prefix ? 'ongoing free access' : '持续免费开放'));
      assert.ok(article.includes(prefix ? 'credit card' : '银行卡'));
      assert.ok(article.includes('href="/openapi.json"'));
      const examples = [...article.matchAll(/<pre><code>(.*?)<\/code><\/pre>/gs)].map(match => match[1]);
      assert.equal(examples.length, 3);
      const sample = JSON.parse(examples[1].replaceAll('&quot;', '"')).data.latest_reset;
      assert.ok(Date.parse(sample.reset_at) > Date.parse(sample.posted_at));
      assert.ok(article.includes(`href="${sample.url}"`));
      for (const [index, endpoint] of [[0,'/api/v1/status'], [2,'/api/v1/resets?tracker=codex&include_banked=1']]) {
        assert.equal(examples[index], esc(`curl -fsS --max-time 10 'https://codex-reset.opentunnel.asia${endpoint}'`));
      }
    }
    if (slug === '/reset-deadlines') {
      assert.ok(graph.some(node=>node['@type']==='Article' && node.citation.length===8));
      const data = graph.find(node=>node['@type']==='Dataset');
      assert.equal(data.distribution.length,2);
      for (const entry of data.distribution) assert.ok(html.includes('>' + entry.contentUrl + '</a>'));
      assert.ok(html.includes('11,511') && html.includes('−01:26:01') && html.includes('+00:02:32'));
      assert.ok(html.includes(prefix ? '12-27 00:00:00' : '12-27 08:00:00'));
      assert.ok(html.includes('first_collected_at') && html.includes('first_confirmed_at'));
    } else if (slug === '/time-zones') {
      assert.ok(html.includes(`href="${prefix}/reset-deadlines"`));
      const article = graph.find(node => node['@type'] === 'Article');
      assert.equal(article.isBasedOn, base + '/timeline.csv');
      assert.ok(lead.replace(/<[^>]+>/g, '').includes(article.isBasedOn), 'plain-text readers can copy the CSV URL');
      assert.equal(article.citation, 'https://gist.github.com/chendaleiQ/6a8453f5c3bf41e51458f9e765634d3a');
      assert.ok(html.includes(`href="${article.citation}"`));
      const pinned = article.citation + '/14a4ef95f8f1aea3d7470635342eff088b719b78';
      for (const file of ['codex-reset-2026-12-29-csv', 'codex-timezones-ipynb']) {
        assert.ok(html.includes(`href="${pinned}#file-${file}"`), route + ' pinned ' + file);
      }
      assert.ok(Buffer.byteLength(html) < 10000, 'short text-first comparison');
      assert.doesNotMatch(html, /src="\/js\/(?:app|history)\.js/);
    } else if (slug === '/timeline') {
      assert.ok(graph.some(node => node['@type'] === 'CollectionPage'));
      const dataset = graph.find(node => node['@type'] === 'Dataset');
      assert.equal(dataset.isAccessibleForFree, true);
      assert.deepEqual(dataset.distribution, [
        {'@type':'DataDownload', encodingFormat:'text/csv', contentUrl:base + '/timeline.csv'},
        {'@type':'DataDownload', encodingFormat:'application/json', contentUrl:base + '/api/timeline'},
      ]);
      assert.equal(html.split('id="download"').length, 2);
      assert.ok(tags(html,'a').some(link => link.href === '/timeline.csv' && link.download === 'codex-reset-timeline.csv'));
      assert.ok(tags(html,'a').some(link => link.href === '/api/timeline'));
      for (const name of ['kind=reset', 'state=confirmed', 'cross_day_beijing']) assert.ok(html.includes(name));
      assert.deepEqual(tags(html,'time').map(tag => tag.datetime), history.map(row => row.at).reverse());
      assert.ok(html.includes('id="latest"'));
      const rows = [...html.matchAll(/<li id="event-[^"]+">([\s\S]*?)<\/li>/g)];
      for (const [i, event] of [...history].reverse().entries()) {
        assert.ok(rows[i][0].startsWith(`<li id="event-${esc(event.id)}">`));
        const source = event.quote_source_url || event.source_url;
        const links = tags(rows[i][1], 'a').map(tag => tag.href);
        assert.deepEqual(links, /^https?:\/\//i.test(source) ? [esc(source)] : [], slug + ' ' + event.id);
      }
    } else if (slug.startsWith('/archive/')) {
      assert.ok(graph.some(node => node['@type'] === 'CollectionPage'), slug);
      const month = slug.slice('/archive/'.length);
      const monthEvents = [...history].reverse().filter(event => {
        const parts = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit'})
          .formatToParts(new Date(event.at));
        const y = parts.find(part => part.type === 'year')?.value, m = parts.find(part => part.type === 'month')?.value;
        return `${y}-${m}` === month;
      });
      assert.ok(monthEvents.length > 0, slug + ' has events');
      assert.ok(html.includes(`href="${prefix}/timeline#latest"`));
      for (const event of monthEvents) {
        assert.ok(html.includes(`id="event-${esc(event.id)}"`));
        const utc = new Date(event.at).toISOString().slice(0,16).replace('T', ' ');
        assert.ok(html.includes(`datetime="${event.at}"`) && html.includes(utc + ' UTC'));
      }
      const confirmed = monthEvents.filter(row => row.kind === 'reset' && row.state === 'confirmed').length;
      const grants = monthEvents.filter(row => row.kind === 'banked').length;
      assert.ok(meta.description.includes(prefix ? `confirmed global resets: ${confirmed}, banked grants: ${grants}`
        : `${confirmed} 条已确认的全局重置记录、${grants} 条备用额度记录`));
      assert.ok(html.split('</article>')[0].includes(`href="${prefix}/timeline"`));
      assert.ok(graph.find(node => node['@type'] === 'CollectionPage').temporalCoverage.endsWith(monthEvents[0].at));
      assert.deepEqual(tags(html, 'time').map(tag => tag.datetime), monthEvents.map(row => row.at), slug + ' times');
    } else {
      assert.ok(graph.some(node => node['@type'] === 'Article'));
      const entry = require('../seo/guides.json')[slug.slice('/guide/'.length)];
      if (entry) {
        const article = graph.find(node => node['@type'] === 'Article');
        assert.equal(article.dateModified, '2026-12-29');
        assert.ok(html.includes(`<time datetime="${article.dateModified}">${article.dateModified}</time>`));
        assert.ok(html.includes(`<h1>${esc(article.headline)}</h1>`));
        assert.equal(article.mainEntityOfPage, base + route);
        assert.ok(article.citation.length && article.citation.every(url => /^https:\/\//.test(url) && html.includes(`href="${esc(url)}"`)));
        assert.ok(html.includes('id="faq"') && html.includes('id="sources"'));
      }
      const questions = graph.find(node => node['@type'] === 'FAQPage').mainEntity;
      assert.ok(questions.length >= 3);
      for (const q of questions) assert.ok(html.includes('<h3>' + esc(q.name) + '</h3><p>' + esc(q.acceptedAnswer.text) + '</p>'), slug + ' faq ' + q.name);
    }
  }
  const allRoutes = routes.concat(topicRoutes);
  for (const path of ['/sitemap.xml','/sitemap-main.xml']) {
    assert.equal((await fetch(base + path)).headers.get('cache-control'), 'public, max-age=300');
  }
  const sitemap = await read('/sitemap.xml', /xml/);
  assert.deepEqual(Array.from(sitemap.matchAll(/<loc>([^<]+)<\/loc>/g), match => match[1]).sort(),
    allRoutes.map(route => base + route).sort());
  assert.equal(await read('/sitemap-main.xml', /xml/), sitemap);
  for (const route of allRoutes) {
    const entry = sitemap.split('<url>').find(part => part.startsWith('<loc>' + base + route + '</loc>'));
    const date = entry.match(/<lastmod>(\d{4}-\d{2}-\d{2})<\/lastmod>/)[1];
    assert.equal(new Date(date).toISOString().slice(0, 10), date);
  }
  const llms = await read('/llms.txt', /text\/plain/);
  assert.match(llms, /Codex/i);
  for (const term of ['AGY','Gemini','Antigravity','Claude Code']) assert.ok(llms.includes(term));
  for (const route of allRoutes) assert.ok(llms.includes('(' + base + route + ')'));
  for (const prefix of ['', '/en']) assert.ok(llms.includes(base + prefix + '/time-zones'));
  assert.ok(llms.includes(base + '/en/timeline#latest'));
  assert.ok(llms.includes('(' + base + '/timeline.csv)'));
  for (const prefix of ['', '/en']) assert.ok(llms.includes(base + prefix + '/timeline#download'));
  for (const prefix of ['', '/en']) assert.ok(llms.includes(base + prefix + '/timeline#announcement-gap'));
  assert.ok(llms.includes('(' + base + '/openapi.json)'));
  const codexFeed = await read('/feed.xml', /rss/);
  const latest = JSON.parse(await read('/api/v1/resets?tracker=codex', /json/)).data[0];
  assert.ok(codexFeed.includes(`<link>${base}/en/timeline#event-${latest.id}</link>`));
  assert.ok(codexFeed.includes(`<guid>${esc(latest.url)}</guid>`));
  for (const [feed, term] of [['/feed.xml','OpenAI Codex'],['/agy/feed.xml','Gemini in Antigravity'],['/claude/feed.xml','Claude Code']]) {
    assert.ok((await read(feed, /rss/)).includes(term));
  }

  for (const route of ['/missing-page', '/en/missing-page']) {
    const res = await fetch(base + route);
    assert.equal(res.status, 404);
    assert.equal(res.headers.get('x-robots-tag'), 'noindex');
    const html = await res.text();
    checkLanguages(html, route);
    checkVisitScript(html, route);
    const cursor = '/js/fluid-cursor.js';
    assert.deepEqual(tags(html, 'script').map(tag => tag.src).filter(Boolean),
      ['/_visit.js', `${cursor}?v=${files['public' + cursor].slice(0, 16)}`], route + ' versioned cursor effect and visit script');
    const meta = tags(html, 'meta');
    assert.ok(meta.some(tag => tag.name === 'robots' && tag.content === 'noindex'));
    checkTheme(meta, false);
  }
  for (const route of ['/archive/2026-01', '/en/archive/2026-01']) {
    const res = await fetch(base + route);
    assert.equal(res.status, 404, route + ' month without ledger events must 404, not redirect');
    assert.equal(res.headers.get('x-robots-tag'), 'noindex', route);
  }
  for (const [from, to] of [
    ['/en', '/en/'], ['/en/codex', '/en/'], ['/agy/', '/agy'], ['/en/agy/', '/en/agy'],
    ['/archive', '/timeline'], ['/en/archive', '/en/timeline'], ['/guide/any', '/guide/codex-5-hour-limit'], ['/en/guide/any', '/en/guide/codex-5-hour-limit'],
  ]) {
    const res = await fetch(base + from, { redirect: 'manual' });
    assert.equal(res.status, 301, from);
    assert.equal(res.headers.get('location'), to, from);
  }
  console.log('PASS: localized SSR tracker, topic, guide and archive documents, assets, cache bypass, legacy calendar, translations, RSS discovery, sitemap, robots, 404 and redirects');
}

delete process.env.DATA_DIR;
withServer(checkSeo).catch(error => { console.error(error); process.exitCode = 1; });
