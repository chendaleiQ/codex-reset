'use strict';

const {codexTimeBasis, crossesBeijingDay} = require('./post-time');

const columns = [
  'id', 'kind', 'state', 'time_basis', 'event_at_utc', 'event_at_beijing',
  'announced_at_utc', 'effective_at_utc', 'observed_at_utc', 'cross_day_beijing',
  'source_url', 'quote_source_url', 'ledger_updated_at_utc',
];

// The ledger validates kinds, states and timestamps. Restrict the two remaining
// external values to public identifiers and post permalinks, excluding formulas,
// delimiters, URL credentials, queries and comments. Never export quote text.
const safeId = id => /^[a-z0-9][a-z0-9_-]*$/i.test(id) ? id : '';
const post = url => typeof url === 'string' && /^https:\/\/(?:x|twitter)\.com\/\w+\/status\/\d+$/i.test(url) ? url : '';
const utc = at => at ? new Date(at).toISOString() : '';
const beijing = at => new Date(Date.parse(at) + 8 * 3600_000).toISOString().replace('Z', '+08:00');

function timelineCsv({events, updated_at}) {
  const lines = [columns.join(',')];
  const updated = utc(updated_at);
  for (const e of events) {
    const cross = crossesBeijingDay(e);
    const row = [
      safeId(e.id), e.kind, e.state, codexTimeBasis(e), utc(e.at), beijing(e.at),
      utc(e.announced_at), utc(e.effective_at), utc(e.observed_at), cross === null ? '' : Number(cross),
      post(e.source_url), post(e.quote_source_url), updated,
    ];
    // The format has no free-text fields. Keep it spreadsheet-safe even if the
    // accepted timestamp range or the ledger schema expands in a future version.
    lines.push(row.map(value => /^[a-z0-9][a-z0-9_:.+\/-]*$/i.test(value) ? value : '').join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

module.exports = {timelineCsv};
