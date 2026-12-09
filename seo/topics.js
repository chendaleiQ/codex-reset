'use strict';
const {codexTimelinePayload} = require('../lib/trackers');
const {esc} = require('./html');

const timeline = 'timeline';
const guide = 'guide/codex-5-hour-limit';
const topics = [timeline, guide];

function topicContent(id, locale, url) {
  const en = locale === 'en';
  const t = (zh, english) => en ? english : zh;
  if (id === timeline) {
    const title = t('Codex 额度重置记录 · 完整历史时间线', 'OpenAI Codex Reset Log · Quota Reset History');
    const description = t('按北京时间倒序查看 OpenAI Codex 额度重置记录。每条记录列出台账时间、全局重置或备用额度类型、生效状态和台账中的来源。', 'Browse the full OpenAI Codex quota reset history in Beijing time, with announcement excerpts, event status and original sources for resets and banked grants.');
    const clock = new Intl.DateTimeFormat(locale, {timeZone:'Asia/Shanghai', dateStyle:'medium', timeStyle:'short'});
    const rows = codexTimelinePayload().events.reverse().map(event => {
      const kind = event.kind === 'banked' ? t('备用额度','Banked grant') : t('全局重置','Global reset');
      const state = event.state === 'confirmed' ? t('已确认','Confirmed') : t('已公告，待确认','Announced, pending confirmation');
      const quote = en ? event.quote_en || event.quote : event.quote_zh || event.quote;
      const sourceUrl = event.quote_source_url || event.source_url;
      const source = /^https?:\/\//i.test(sourceUrl) ? ' · <a href="' + esc(sourceUrl) + '">' + t('来源','Source') + '</a>' : '';
      return `<li><time datetime="${esc(event.at)}">${esc(clock.format(new Date(event.at)))}</time> · ${kind} · ${state}<p>${esc(quote)}${source}</p></li>`;
    });
    return {title, description, body:`<p>${t('时间均为北京时间（UTC+8）。已确认的重置优先展示生效或观测时间，其他事件使用台账记录时间。备用额度单独标记。','Dates use Beijing time (UTC+8). Confirmed resets use the effective or observed time when available. Other entries use their recorded time. Banked grants are labeled separately.')}</p><ol>${rows.join('')}</ol>`,
      graph:[{'@type':'CollectionPage', name:title, url, description, inLanguage:locale},
        {'@type':'Dataset', name:title, url, description, inLanguage:locale, distribution:{'@type':'DataDownload', encodingFormat:'application/json', contentUrl:new URL('/api/timeline', url).href}}]};
  }
  const title = t('Codex 5 小时限额与重置时间：个人窗口和全局重置', 'Codex 5-Hour Rate Limit vs. Global Reset');
  const description = t('了解 Codex 5 小时窗口从什么时候开始、每周限额如何影响继续使用，以及怎样按北京时间核对 OpenAI 的公开全局重置公告。','Learn when your personal five-hour window refreshes, how the weekly allowance affects access, and how to check a global reset announcement in Beijing time.');
  const faq = [
    [t('Codex 5 小时限额什么时候重置？','When does my five-hour window reset?'), t('从本窗口第一次使用开始计时。例如北京时间 09:00 发出第一次请求，对应的窗口在 14:00 到期。另一个账号的起点可以不同。','The window starts with your first request. If that request is at 09:00 Beijing time, the window expires at 14:00. Another account can have a different start time.')],
    [t('为什么 5 小时窗口刷新后仍可能受限？','Why might I still be limited after five hours?'), t('每周额度单独计算。若每周额度已用完，新的 5 小时窗口本身不会补足周额度。可在账号的用量页面查看自己的窗口和剩余额度。','The weekly allowance is tracked separately. A fresh five-hour window does not replenish an exhausted weekly allowance. Check your account usage page for your own limits.')],
    [t('官方全局重置会替代个人窗口吗？','Does a global reset replace my personal window?'), t('全局重置是 OpenAI 另行宣布的额度调整。个人窗口按账号使用时间自然刷新，无须等待公告。本站记录公开事件，无法读取你的个人余额。','A global reset is a separate allowance adjustment announced by OpenAI. Your personal window refreshes on its own usage schedule without an announcement. This tracker records public events and cannot read your balance.')],
    [t('在哪里按北京时间核对公告？','How do I read an announcement in Beijing time?'), t('时间线直接显示北京时间。追踪器首页可以在太平洋时间和本地时间之间切换；设备时区设为北京时，选择本地时间即可。点击来源可核对公告原文。','The timeline displays Beijing time directly. On the tracker, switch from Pacific to local time on a device set to Beijing time. Follow the source link to read the original announcement.')],
  ];
  return {title, description, body:'<h2>' + t('常见问题','Frequently asked questions') + '</h2>' + faq.map(([q,a]) => `<h3>${q}</h3><p>${a}</p>`).join(''),
    graph:[{'@type':'Article', headline:title, description, url, inLanguage:locale}, {'@type':'FAQPage', mainEntity:faq.map(([name,text]) => ({'@type':'Question', name, acceptedAnswer:{'@type':'Answer', text}}))}]};
}
module.exports = {topics, timeline, guide, topicContent};
