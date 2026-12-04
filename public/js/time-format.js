'use strict';

// Shared by the server-rendered page and the browser after it knows the visitor's timezone.
function trackerTimeFormat(locale, mode, now, timeZone = mode === 'pt' ? 'America/Los_Angeles' : undefined) {
  const zh = locale.startsWith('zh'), language = zh ? 'zh-CN' : 'en-US';
  const zoneName = mode === 'pt' ? (zh ? '美国太平洋时间' : 'Pacific time') : (zh ? '本地时间' : 'local time');
  const formatter = options => new Intl.DateTimeFormat(language, {timeZone, ...options});
  const year = formatter({year:'numeric'}), thisYear = year.format(now);
  const shortDay = formatter({month:'short', day:'numeric'});
  const fullDay = formatter({year:'numeric', month:'short', day:'numeric'});
  const day = d => (year.format(d) === thisYear ? shortDay : fullDay).format(d);
  const hours = formatter({hour:'numeric', minute:'2-digit', hourCycle:zh ? 'h23' : 'h12',
    timeZoneName: !zh && mode === 'pt' ? 'short' : undefined});
  const relative = new Intl.RelativeTimeFormat(language);

  function clock(d) {
    if (!zh) return hours.format(d).replace(/\u202f/g, ' ');
    const [hour, minute] = hours.format(d).split(':').map(Number);
    const period = hour < 6 ? '凌晨' : hour < 12 ? '上午' : hour === 12 ? '中午' : hour < 18 ? '下午' : '晚上';
    return period + (hour > 12 ? hour - 12 : hour) + '点' + (minute ? minute + '分' : '');
  }

  return (at, options = {}) => {
    const d = new Date(at);
    if (!Number.isFinite(d.getTime())) return '—';
    if ('rel' in options) {
      const diff = (d - now) / 1000, abs = Math.abs(diff);
      if (abs < 60) return diff > 0 ? (zh ? '马上' : 'in a moment') : (zh ? '刚刚' : 'just now');
      const [unit, size] = abs < 3600 ? ['minute', 60] : abs < 172800 ? ['hour', 3600] : ['day', 86400];
      return relative.format(Math.round(diff / size), unit);
    }
    const dateOnly = options.precision === 'day';
    const end = options.end && new Date(options.end);
    const range = end && end > d, approx = 'approx' in options;
    const prep = options.prep || '';
    if (zh) {
      let value = zoneName + ' ' + day(d) + (dateOnly ? '' : clock(d));
      if (range) value += '至' + (dateOnly || fullDay.format(end) !== fullDay.format(d) ? day(end) : '') + (dateOnly ? '' : clock(end));
      const suffix = {by:'前', before:'前', until:'为止', from:'起', since:'起', after:'后'}[prep] || '';
      return (prep === 'from' || prep === 'since' ? '从' : '') + value + (approx ? '左右' : '') + suffix;
    }
    const local = mode === 'local' ? ' local time' : '';
    let value;
    if (range) {
      const sameDay = fullDay.format(d) === fullDay.format(end);
      const start = dateOnly ? day(d) : clock(d) + (sameDay ? '' : ' on ' + day(d));
      const finish = dateOnly ? day(end) : clock(end) + local + ' on ' + day(end);
      value = (approx ? 'roughly between ' : 'between ') + start + ' and ' + finish;
      if (dateOnly) value += ' (' + zoneName + ')';
    } else if ('mention' in options) {
      value = (prep ? prep + ' ' : '') + (approx ? 'around ' : '')
        + (dateOnly ? day(d) + ' (' + zoneName + ')' : clock(d) + local + ' on ' + day(d));
    } else {
      value = day(d) + (dateOnly ? ' (' + zoneName + ')' : ' at ' + clock(d) + local);
    }
    return value[0].toUpperCase() + value.slice(1);
  };
}

function trackerMentionOptions(mention) {
  const options = {mention:''};
  if (mention.precision === 'day') options.precision = 'day';
  if (Date.parse(mention.end_iso) > Date.parse(mention.iso)) options.end = mention.end_iso;
  const phrase = mention.raw || '';
  const label = mention.label_en || '';
  const relation = /\b(by|before|until|from|since|after|at)\b/i;
  const prep = relation.exec(phrase) || relation.exec(label);
  if (prep) options.prep = prep[1].toLowerCase();
  if (/~|\b(?:around|about|approx(?:imate(?:ly)?)?)\b|左右|大约|约莫/i.test([phrase, label, mention.label_zh].join(' '))) options.approx = '';
  return options;
}

if (typeof module !== 'undefined') module.exports = {trackerTimeFormat, trackerMentionOptions};
