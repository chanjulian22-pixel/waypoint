// Dates are ISO strings ("2027-01-15") everywhere in domain code. No Date objects leak out.

const pad = n => String(n).padStart(2, '0');

export const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

export function parts(s) {
  const [y, m, d] = s.split('-').map(Number);
  return { y, m, d: d || 1 };
}

export const monthKey = s => s.slice(0, 7);
export const yearOf = s => Number(s.slice(0, 4));

export function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** 0 = Sunday … 6 = Saturday */
export function weekday(s) {
  const { y, m, d } = parts(s);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function addDays(s, n) {
  const { y, m, d } = parts(s);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return iso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/** Same day-of-month n months later, clamped to the month's length. */
export function addMonths(s, n) {
  const { y, m, d } = parts(s);
  const idx = y * 12 + (m - 1) + n;
  const ny = Math.floor(idx / 12), nm = (idx % 12) + 1;
  return iso(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

export const monthStart = s => s.slice(0, 7) + '-01';
export function monthEnd(s) {
  const { y, m } = parts(s);
  return iso(y, m, daysInMonth(y, m));
}

export function daysBetween(a, b) {
  const pa = parts(a), pb = parts(b);
  return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / 86400000);
}

export function monthsBetween(a, b) {
  const pa = parts(a), pb = parts(b);
  return (pb.y - pa.y) * 12 + (pb.m - pa.m);
}

const isWeekend = s => { const w = weekday(s); return w === 0 || w === 6; };

/** The n-th (1-based) given weekday of a month; n = -1 for the last one. */
function nthWeekday(y, m, wd, n) {
  if (n > 0) {
    const first = weekday(iso(y, m, 1));
    return iso(y, m, 1 + ((wd - first + 7) % 7) + (n - 1) * 7);
  }
  const last = daysInMonth(y, m);
  return iso(y, m, last - ((weekday(iso(y, m, last)) - wd + 7) % 7));
}

/**
 * US bank holidays (the Federal Reserve's list), when payroll can't settle. One that falls on a
 * Sunday is observed on Monday; one on a Saturday isn't moved (banks are open that Friday).
 */
export function isBankHoliday(s) {
  const { y, m, d } = parts(s);
  const fixed = [[1, 1], [6, 19], [7, 4], [11, 11], [12, 25]];
  for (const [fm, fd] of fixed) {
    if (m === fm && d === fd) return weekday(s) !== 6;
    if (weekday(s) === 1 && addDays(s, -1) === iso(y, fm, fd)) return true; // Sunday holiday → Monday
  }
  const floating = [[1, 1, 3], [2, 1, 3], [5, 1, -1], [9, 1, 1], [10, 1, 2], [11, 4, 4]]; // MLK, Presidents, Memorial, Labor, Columbus, Thanksgiving
  return floating.some(([fm, wd, n]) => m === fm && s === nthWeekday(y, fm, wd, n));
}

function previousBusinessDay(s) {
  let t = s;
  while (isWeekend(t) || isBankHoliday(t)) t = addDays(t, -1);
  return t;
}

function nextBusinessDay(s) {
  let t = s;
  while (isWeekend(t) || isBankHoliday(t)) t = addDays(t, 1);
  return t;
}

// How you're paid. Set once from your profile (see store.js); every payday calculation uses it.
//   semi-15-last: the 15th and the last business day   semi-1-15: the 1st and the 15th
//   monthly: one day a month ({ day: 1–31, or 'last' })
//   biweekly / weekly: every 14 / 7 days from any payday you give ({ anchor: 'YYYY-MM-DD' })
export const PAY_SCHEDULES = {
  'semi-15-last': { label: 'Twice a month · 15th and last day', perYear: 24 },
  'semi-1-15': { label: 'Twice a month · 1st and 15th', perYear: 24 },
  biweekly: { label: 'Every two weeks', perYear: 26 },
  weekly: { label: 'Every week', perYear: 52 },
  monthly: { label: 'Once a month', perYear: 12 },
};
let schedule = { type: 'semi-15-last' };
export function setPaySchedule(s) { schedule = s && PAY_SCHEDULES[s.type] ? s : { type: 'semi-15-last' }; }
export const paySchedule = () => schedule;
export const payPeriodsPerYear = () => PAY_SCHEDULES[schedule.type].perYear;

/**
 * Paydays in a month, in order, for your pay schedule. One that falls on a weekend or a bank
 * holiday is paid the business day before (the 1st moves forward, so it stays in its month).
 * `index` is the paycheck's position in the month: 1 for the first, 2 for the second, and so on.
 */
export function paydaysInMonth(y, m) {
  const last = daysInMonth(y, m);
  let dates;
  switch (schedule.type) {
    case 'semi-1-15': dates = [nextBusinessDay(iso(y, m, 1)), previousBusinessDay(iso(y, m, 15))]; break;
    case 'monthly': {
      const day = schedule.day === 'last' ? last : Math.min(Number(schedule.day) || 1, last);
      dates = [day === 1 ? nextBusinessDay(iso(y, m, 1)) : previousBusinessDay(iso(y, m, day))];
      break;
    }
    case 'weekly':
    case 'biweekly': {
      const step = schedule.type === 'weekly' ? 7 : 14;
      const anchor = /^\d{4}-\d{2}-\d{2}$/.test(schedule.anchor || '') ? schedule.anchor : '2026-01-02';
      const first = iso(y, m, 1);
      let d = addDays(first, ((daysBetween(first, anchor) % step) + step) % step);
      dates = [];
      for (; d <= iso(y, m, last); d = addDays(d, step)) {
        const paid = previousBusinessDay(d);
        dates.push(paid.slice(0, 7) === d.slice(0, 7) ? paid : d);
      }
      break;
    }
    default: dates = [previousBusinessDay(iso(y, m, 15)), previousBusinessDay(iso(y, m, last))];
  }
  return dates.map((date, i) => ({ date, index: i + 1 }));
}

/** Every payday with start <= date <= end, in order. */
export function paydaysBetween(start, end) {
  const out = [];
  let { y, m } = parts(start);
  const last = parts(end);
  while (y < last.y || (y === last.y && m <= last.m)) {
    for (const p of paydaysInMonth(y, m)) if (p.date >= start && p.date <= end) out.push(p);
    m++;
    if (m > 12) { m = 1; y++; }
  }
  return out;
}

/** The first payday on or after `date`. */
export function nextPayday(date) {
  const { y, m } = parts(date);
  for (let k = 0; k < 4; k++) {
    const t = parts(addMonths(iso(y, m, 1), k));
    const hit = paydaysInMonth(t.y, t.m).find(p => p.date >= date);
    if (hit) return hit;
  }
  return null;
}
