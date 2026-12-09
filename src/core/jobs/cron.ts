export interface CronFields {
  minute: Set<number>;
  hour: Set<number>;
  dayOfMonth: Set<number>;
  month: Set<number>;
  dayOfWeek: Set<number>;
}

const RANGES: Array<[number, number]> = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 6],
];

function parseField(text: string, min: number, max: number): Set<number> {
  const out = new Set<number>();
  for (const part of text.split(',')) {
    const [rangeText, stepText] = part.split('/');
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step <= 0) throw new Error(`bad cron step: ${part}`);
    let start: number;
    let end: number;
    if (rangeText === '*') {
      start = min;
      end = max;
    } else if (rangeText.includes('-')) {
      const [a, b] = rangeText.split('-').map(Number);
      start = a;
      end = b;
    } else {
      start = Number(rangeText);
      end = stepText === undefined ? start : max;
    }
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) {
      throw new Error(`bad cron range: ${part}`);
    }
    for (let value = start; value <= end; value += step) out.add(value);
  }
  if (out.size === 0) throw new Error(`empty cron field: ${text}`);
  return out;
}

/** Parses a five-field cron expression: minute hour day-of-month month day-of-week. */
export function parseCron(expression: string): CronFields {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error(`cron needs 5 fields, got ${fields.length}`);
  return {
    minute: parseField(fields[0], ...RANGES[0]),
    hour: parseField(fields[1], ...RANGES[1]),
    dayOfMonth: parseField(fields[2], ...RANGES[2]),
    month: parseField(fields[3], ...RANGES[3]),
    dayOfWeek: parseField(fields[4], ...RANGES[4]),
  };
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

interface Parts {
  minute: number;
  hour: number;
  day: number;
  month: number;
  dayOfWeek: number;
}

function partsInZone(date: Date, timeZone: string): Parts {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    weekday: 'short',
  });
  const map = new Map<string, string>();
  for (const part of formatter.formatToParts(date)) map.set(part.type, part.value);
  return {
    minute: Number(map.get('minute')),
    hour: Number(map.get('hour')) % 24,
    day: Number(map.get('day')),
    month: Number(map.get('month')),
    dayOfWeek: WEEKDAYS.indexOf(map.get('weekday') ?? ''),
  };
}

function matches(fields: CronFields, parts: Parts): boolean {
  if (!fields.minute.has(parts.minute)) return false;
  if (!fields.hour.has(parts.hour)) return false;
  if (!fields.month.has(parts.month)) return false;
  const dom = fields.dayOfMonth.has(parts.day);
  const dow = fields.dayOfWeek.has(parts.dayOfWeek);
  const domWild = fields.dayOfMonth.size === 31;
  const dowWild = fields.dayOfWeek.size === 7;
  if (domWild && dowWild) return true;
  if (domWild) return dow;
  if (dowWild) return dom;
  return dom || dow;
}

/** Returns the first matching minute strictly after `from`, in the given IANA zone. */
export function nextRunAt(expression: string, from: Date, timeZone = 'UTC'): Date {
  const fields = parseCron(expression);
  const start = new Date(Math.floor(from.getTime() / 60_000) * 60_000 + 60_000);
  for (let i = 0; i < 366 * 24 * 60; i += 1) {
    const candidate = new Date(start.getTime() + i * 60_000);
    if (matches(fields, partsInZone(candidate, timeZone))) return candidate;
  }
  throw new Error(`cron ${expression} did not match within a year`);
}
