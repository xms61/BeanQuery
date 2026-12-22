import { describe, expect, test } from 'vitest';
import { altitudeText, dateRange, dayLabel, dayNumber, dayRange, planDate } from './format.js';

describe('a day of the plan', () => {
  test('is named with its sign, and day 0 without a second "day"', () => {
    expect([dayLabel(0), dayLabel(19), dayLabel(-2)]).toEqual(['day 0', '+19', '-2']);
    expect([dayNumber(0), dayNumber(19), dayNumber(-2)]).toEqual(['0', '+19', '-2']);
    expect(dayRange({ from: 0, to: 5 })).toBe('day 0 to +5');
  });

  test('has a date up to the year 9999, and is far off after it', () => {
    expect(planDate('2026-09-18', 12)).toBe('30 Sept');
    expect(planDate('9999-12-30', 1)).toBe('31 Dec');
    expect(planDate('9999-12-30', 2)).toBe('far off');
    expect(planDate('2026-09-18', Number.MAX_SAFE_INTEGER)).toBe('far off');
    expect(dateRange('2026-09-18', 12, 14)).toBe('30 Sept to 2 Oct');
    expect(dateRange('2026-09-18', 12, 900_000_000)).toBe('30 Sept to far off');
    expect(dateRange('2026-09-18', 900_000_000, 900_000_001)).toBe('far off');
  });
});

describe('an altitude', () => {
  test('shows as printed, else as its range, else as nothing', () => {
    expect(altitudeText({ printed: '+2200m', min_m: 2200, max_m: 2300 })).toBe('+2200m');
    expect(altitudeText({ printed: null, min_m: 1900, max_m: 2100 })).toBe('1900 to 2100 m');
    expect(altitudeText({ printed: null, min_m: 1900, max_m: 1900 })).toBe('1900 m');
    expect(altitudeText({ printed: null, min_m: 0, max_m: 0 })).toBe('0 m');
    expect(altitudeText({ printed: null, min_m: null, max_m: null })).toBeNull();
  });
});
