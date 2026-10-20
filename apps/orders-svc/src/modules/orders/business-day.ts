/**
 * Civil-day boundaries in an IANA time zone. Offsets come from the time zone database for each
 * instant, so a rule change (Paraguay moved to permanent UTC-3 in 2024) is applied without a
 * fixed offset in code.
 */

export interface BusinessDay {
  date: string;
  timeZone: string;
  start: Date;
  end: Date;
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const zonedParts = (instant: Date, timeZone: string): Record<string, number> => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);
  return Object.fromEntries(
    parts.filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]),
  );
};

/** Milliseconds the zone is ahead of UTC at the given instant. */
const offsetAt = (instant: Date, timeZone: string): number => {
  const parts = zonedParts(instant, timeZone);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
};

/** First instant of the civil date in the zone (handles a midnight that DST skips). */
const startOfZonedDate = (year: number, month: number, day: number, timeZone: string): Date => {
  const wallClock = Date.UTC(year, month - 1, day);
  let candidate = wallClock - offsetAt(new Date(wallClock), timeZone);
  candidate = wallClock - offsetAt(new Date(candidate), timeZone);
  const local = zonedParts(new Date(candidate), timeZone);
  if (local.day !== day) {
    // Midnight did not exist that day; the day starts at the first instant after the jump.
    candidate += 60 * 60 * 1000;
  }
  return new Date(candidate);
};

export const zonedDateOf = (instant: Date, timeZone: string): string => {
  const parts = zonedParts(instant, timeZone);
  return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
};

export const businessDay = (date: string, timeZone: string): BusinessDay => {
  const match = DATE_PATTERN.exec(date);
  if (!match) throw new RangeError(`Invalid civil date: ${date}`);
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new RangeError(`Invalid civil date: ${date}`);
  }
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  return {
    date,
    timeZone,
    start: startOfZonedDate(year, month, day, timeZone),
    end: startOfZonedDate(
      next.getUTCFullYear(),
      next.getUTCMonth() + 1,
      next.getUTCDate(),
      timeZone,
    ),
  };
};

export const currentBusinessDay = (timeZone: string, now = new Date()): BusinessDay =>
  businessDay(zonedDateOf(now, timeZone), timeZone);
