'use strict';

const pacificDateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
});
const pacificDate = at => pacificDateFormat.format(new Date(at));
const codexConfirmedAt = row => row.effective_at || row.observed_at || row.at || row.announced_at;
const codexPending = row => row.state === 'announced' || row.state === 'preview';
const confirmedReset = row => row.kind === 'reset' && row.state === 'confirmed';
const codexEventAt = row => confirmedReset(row) ? codexConfirmedAt(row) : row.at;

function codexTimeBasis(event) {
  if (!confirmedReset(event)) return 'recorded';
  return event.effective_at ? 'effective' : event.observed_at ? 'observed' : 'recorded';
}

// Compare calendar dates only for confirmed resets with both recorded instants.
// A missing observation cannot be inferred from the effective or event time.
const beijingDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
});
function crossesBeijingDay(event) {
  if (!confirmedReset(event) || !event.announced_at || !event.observed_at) return null;
  return beijingDate.format(new Date(event.announced_at)) !== beijingDate.format(new Date(event.observed_at));
}

function xPostTime(url) {
  const id = /\/status\/(\d{17,19})(?:$|[?#])/.exec(String(url ?? ''))?.[1];
  return id ? new Date(Number(BigInt(id) >> 22n) + 1288834974657).toISOString() : null;
}

module.exports = {codexTimeBasis, crossesBeijingDay, codexConfirmedAt, codexEventAt, codexPending, confirmedReset, pacificDate, xPostTime};
