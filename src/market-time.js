/**
 * NSE trading-clock helpers. Everything is computed in IST (UTC+05:30) explicitly,
 * so the app behaves the same whatever time zone the computer is set to.
 */

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const SESSION_MINUTES = 375; // 09:15 to 15:30

/** Calendar parts of `now` in IST: { date: "YYYY-MM-DD", hm: "HH:MM", weekday: 0-6 }. */
export function istParts(now = new Date()) {
  const shifted = new Date(now.getTime() + IST_OFFSET_MS);
  const iso = shifted.toISOString();
  return { date: iso.slice(0, 10), hm: iso.slice(11, 16), hms: iso.slice(11, 19), weekday: shifted.getUTCDay() };
}

/** Today's date in IST. */
export const istToday = (now = new Date()) => istParts(now).date;

/** A Date for a wall-clock time on a given IST date. */
export function istTime(isoDate, hours, minutes) {
  const hh = String(hours).padStart(2, '0');
  const mm = String(minutes).padStart(2, '0');
  return new Date(Date.parse(`${isoDate}T${hh}:${mm}:00+05:30`));
}

export const isWeekend = (weekday) => weekday === 0 || weekday === 6;

/** 'pre-open' before 09:15, 'open' until 15:31, otherwise 'closed'. Weekends are always closed. */
export function marketState(now = new Date()) {
  const { hm, weekday } = istParts(now);
  if (isWeekend(weekday)) return 'closed';
  if (hm < '09:15') return 'pre-open';
  if (hm <= '15:31') return 'open';
  return 'closed';
}

/** Share of today's session that has elapsed, clamped to [0.08, 1] so early-morning volume pace stays sane. */
export function sessionFraction(now = new Date()) {
  const open = istTime(istToday(now), 9, 15);
  return Math.min(Math.max((now - open) / (SESSION_MINUTES * 60000), 0.08), 1);
}

/** When an hourly bar closes: an hour after it opens, or 15:30 for the last bar of the day. */
export function hourlyBarEnd(bar) {
  const start = new Date(Date.parse(bar.t));
  const end = new Date(start.getTime() + 60 * 60 * 1000);
  const close = istTime(bar.d, 15, 30);
  return end > close && start < close ? close : end;
}
