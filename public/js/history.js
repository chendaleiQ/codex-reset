'use strict';

const ResetHistory = (() => {
  const pacific = 'America/Los_Angeles';
  const dayMs = 86_400_000;
  const dateFormats = new Map();

  function dateKey(instant, timeZone = pacific) {
    if (!dateFormats.has(timeZone)) {
      dateFormats.set(timeZone, new Intl.DateTimeFormat('en-US', {
        timeZone, year:'numeric', month:'2-digit', day:'2-digit',
      }));
    }
    const parts = Object.fromEntries(dateFormats.get(timeZone).formatToParts(new Date(instant)).map(p => [p.type, p.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  }

  function heatmapFor(resets, {now = Date.now(), locale = 'zh-CN', timeZone = pacific} = {}) {
    const today = dateKey(now, timeZone);
    // UTC midnight indexes calendar dates; real local days can be 23 or 25 hours.
    const todayIndex = Date.parse(today);
    let start = todayIndex - 29 * 7 * dayMs;
    const counts = new Map();
    for (const row of resets) {
      const key = dateKey(row.reset_at || row.announced_at, timeZone);
      counts.set(key, (counts.get(key) || 0) + 1);
      start = Math.min(start, Date.parse(key));
    }
    start -= new Date(start).getUTCDay() * dayMs;
    const end = todayIndex + (6 - new Date(todayIndex).getUTCDay()) * dayMs;
    const multiYear = new Date(start).getUTCFullYear() !== new Date(todayIndex).getUTCFullYear();
    const months = Array((end - start + dayMs) / (7 * dayMs)).fill('');
    const cells = [];
    const monthName = new Intl.DateTimeFormat(locale, {month:'short', timeZone:'UTC'});
    for (let ms = start; ms <= end; ms += dayMs) {
      const day = new Date(ms), date = day.toISOString().slice(0, 10);
      const week = Math.floor(cells.length / 7);
      if (ms === start || (ms <= todayIndex && day.getUTCDate() === 1)) {
        const hasYear = multiYear && (week === 0 || day.getUTCMonth() === 0);
        const year = date.slice(2, 4);
        months[week] = locale.startsWith('zh')
          ? `${hasYear ? year + '年' : ''}${day.getUTCMonth() + 1}月`
          : monthName.format(day) + (hasYear ? " '" + year : '');
      }
      cells.push({date, count:counts.get(date) || 0, future:ms > todayIndex});
    }
    return {today, weeks:months.length, months, cells};
  }

  function markup(resets, locale, now, timeZone = pacific) {
    const {today, months, cells} = heatmapFor(resets, {locale, now, timeZone});
    const dateLabel = new Intl.DateTimeFormat(locale, {timeZone:'UTC', dateStyle:'long'});
    const zh = locale.startsWith('zh');
    return {
      today,
      months: months.map(label => `<span>${label}</span>`).join(''),
      cells: cells.map(({date, count, future}) => {
        let status = zh ? '无重置' : 'No reset';
        if (future) status = zh ? '未来' : 'Future';
        else if (count) status = zh ? `${count} 次重置` : `${count} reset${count === 1 ? '' : 's'}`;
        const title = dateLabel.format(Date.parse(date)) + ' · ' + status;
        return `<span class="d${future ? ' f' : count ? ' r' : ''}" title="${title}"${date === today ? ' aria-current="date"' : ''}></span>`;
      }).join(''),
    };
  }

  function refresh(timeZone, now) {
    const history = document.querySelector('.history');
    const list = document.querySelector('.log-list');
    if (!history || !list) return;
    const zone = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const caption = history.querySelector('.caption');
    const label = timeZone ? caption.dataset.pt : caption.dataset.local;
    if (caption.textContent !== label) caption.textContent = label;
    if (history.dataset.zone === zone && history.dataset.today === dateKey(now, zone)) return;
    const rows = Array.from(list.querySelectorAll('.reset'), el => ({
      reset_at: el.dataset.resetAt || el.querySelector('.when time')?.dateTime,
    }));
    if (rows.some(row => !Number.isFinite(Date.parse(row.reset_at)))) return;
    const view = markup(rows, document.documentElement.lang, now, zone);
    history.querySelector('.heat-months').innerHTML = view.months;
    history.querySelector('.heat').innerHTML = view.cells;
    history.dataset.zone = zone;
    history.dataset.today = view.today;
  }

  return {pacific, dateKey, heatmapFor, markup, refresh};
})();

if (typeof module === 'object') module.exports = ResetHistory;
