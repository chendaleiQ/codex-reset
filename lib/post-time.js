'use strict';

const pacificDateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
});
const pacificDate = at => pacificDateFormat.format(new Date(at));
const codexConfirmedAt = row => row.effective_at || row.observed_at || row.at || row.announced_at;
const codexPending = row => row.state === 'announced' || row.state === 'preview';
const confirmedReset = row => row.kind === 'reset' && row.state === 'confirmed';
const codexEventAt = row => confirmedReset(row) ? codexConfirmedAt(row) : row.at;

function xPostTime(url) {
  const id = /\/status\/(\d{17,19})(?:$|[?#])/.exec(String(url ?? ''))?.[1];
  return id ? new Date(Number(BigInt(id) >> 22n) + 1288834974657).toISOString() : null;
}

module.exports = {codexConfirmedAt, codexEventAt, codexPending, confirmedReset, pacificDate, xPostTime};
