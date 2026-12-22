import type { Phase } from '../bag/library.js';
import type { ContractBag } from '../contract/bag-json.js';

const lastDate = Date.parse('9999-12-31T00:00:00Z');

/**
 * A YYYY-MM-DD date some days on, worked out in UTC so no time zone or DST shift moves a day. Null past the year 9999:
 * a plan can hold any whole number of days.
 */
function addDays(date: string, days: number): string | null {
  const time = Date.parse(`${date}T00:00:00Z`) + days * 86_400_000;
  return time > lastDate ? null : new Date(time).toISOString().slice(0, 10);
}

const format = (date: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...options }).format(new Date(`${date}T00:00:00Z`));

/** "25 Sep" */
export const shortDate = (date: string) => format(date, { day: 'numeric', month: 'short' });
/** "12 Oct 2026" */
export const fullDate = (date: string) => format(date, { day: 'numeric', month: 'short', year: 'numeric' });
/** "Fri 9 Oct" */
export const weekdayDate = (date: string) => format(date, { weekday: 'short', day: 'numeric', month: 'short' });
/** "Wednesday 7 October" */
export const longDate = (date: string) => format(date, { weekday: 'long', day: 'numeric', month: 'long' });
/** "18 October" */
export const dayMonth = (date: string) => format(date, { day: 'numeric', month: 'long' });
/** "Sep 2026", from YYYY-MM */
export const monthLabel = (month: string) => format(`${month}-01`, { month: 'short', year: 'numeric' });

/** An amount in cents of an ISO 4217 currency, as "€18.00" or "CHF 20.00". */
export const money = (cents: number, currency: string) =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(cents / 100);

/** A day of the plan with its sign, as "+19", to go after the word "day". */
export const dayNumber = (day: number) => `${day > 0 ? '+' : ''}${day}`;

/** A day of the plan on its own, as "+19"; day 0 is "day 0". */
export const dayLabel = (day: number) => (day === 0 ? 'day 0' : dayNumber(day));

/** The date of a day of the plan, as "25 Sep" or as `show` writes it; "far off" when it is past the year 9999. */
export function planDate(roastDate: string, day: number, show: (date: string) => string = shortDate): string {
  const date = addDays(roastDate, day);
  return date === null ? 'far off' : show(date);
}

/** A window of plan days, as "+28 to +30", or "+12" when it is one day. */
export const dayRange = (window: { from: number; to: number }) =>
  window.from === window.to ? dayLabel(window.from) : `${dayLabel(window.from)} to ${dayLabel(window.to)}`;

/** "16 to 18 Oct", or "30 Oct to 2 Nov" across months. */
export function dateRange(roastDate: string, from: number, to: number): string {
  const start = addDays(roastDate, from);
  const end = addDays(roastDate, to);
  if (start === end) return planDate(roastDate, from);
  return start !== null && start.slice(0, 7) === end?.slice(0, 7)
    ? `${format(start, { day: 'numeric' })} to ${shortDate(end)}`
    : `${planDate(roastDate, from)} to ${planDate(roastDate, to)}`;
}

export const phaseLabels: Record<Phase, string> = {
  resting: 'Resting',
  rested: 'Rested',
  peak: 'In peak',
  past: 'Past peak',
  frozen: 'Frozen',
  no_roast_date: 'No roast date',
  no_plan: 'No plan',
};

export const processLabel = (process: string) => process.charAt(0).toUpperCase() + process.slice(1);

/** An altitude as the bag prints it, else its range, as "1900 to 2100 m". Null when the bag gives neither. */
export function altitudeText({ printed, min_m, max_m }: ContractBag['coffee']['altitude']): string | null {
  if (printed !== null || min_m === null || max_m === null) return printed;
  return min_m === max_m ? `${min_m} m` : `${min_m} to ${max_m} m`;
}

/** "Kenya, Nyeri" */
export const origin = (country: string | null, region: string | null) =>
  [country, region].filter((part) => part !== null && part !== '').join(', ');
