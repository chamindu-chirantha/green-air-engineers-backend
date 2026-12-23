/**
 * Parses a YYYY-MM-DD string or Date into a UTC midnight Date.
 */
export function parseUtcDateOnly(input: Date | string): Date | null {
  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) return null;
    return new Date(
      Date.UTC(input.getUTCFullYear(), input.getUTCMonth(), input.getUTCDate()),
    );
  }

  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]) - 1;
    const day = Number(isoMatch[3]);
    const date = new Date(Date.UTC(year, month, day));
    if (
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month &&
      date.getUTCDate() === day
    ) {
      return date;
    }
    return null;
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Date(
    Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()),
  );
}

/**
 * Adds `months` calendar months in UTC, clamping to the last valid day
 * of the target month (e.g., Oct 31 + 4 months -> Feb 28 or Feb 29 in leap years).
 */
export function addCalendarMonthsUtc(
  serviceDateInput: Date | string,
  months = 4,
): Date {
  const base = parseUtcDateOnly(serviceDateInput);
  if (!base) {
    throw new Error('Invalid service date.');
  }

  const startYear = base.getUTCFullYear();
  const startMonth = base.getUTCMonth();
  const startDay = base.getUTCDate();

  const totalMonths = startMonth + months;
  const targetYear = startYear + Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;

  const lastDayOfTargetMonth = new Date(
    Date.UTC(targetYear, targetMonth + 1, 0),
  ).getUTCDate();

  const targetDay = Math.min(startDay, lastDayOfTargetMonth);
  return new Date(Date.UTC(targetYear, targetMonth, targetDay));
}

export function formatUtcDateIso(date: Date): string {
  return date.toISOString().slice(0, 10);
}
