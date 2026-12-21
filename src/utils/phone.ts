export interface NormalizedSriLankanPhone {
  normalized: string; // e.g. "+94771234567"
  display: string; // e.g. "+94 77 123 4567"
}

const E164_SL_REGEX = /^\+94([1-9]\d{8})$/;

/**
 * Normalizes Sri Lankan phone numbers (e.g. 0771234567, 077-123-4567,
 * +94 77 123 4567, 94771234567, 771234567) to E.164 (+94XXXXXXXXX)
 * and produces a consistent readable display format (+94 XX XXX XXXX).
 */
export function normalizeSriLankanPhone(
  rawInput: string,
): NormalizedSriLankanPhone | null {
  if (typeof rawInput !== 'string') return null;

  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  // Strip spaces, dashes, dots, and parentheses
  let digits = trimmed.replace(/[\s\-().]/g, '');

  if (digits.startsWith('+')) {
    digits = digits.slice(1);
  } else if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }

  if (!/^\d+$/.test(digits)) {
    return null;
  }

  let national9: string;
  if (digits.length === 10 && digits.startsWith('0')) {
    national9 = digits.slice(1);
  } else if (digits.length === 11 && digits.startsWith('94')) {
    national9 = digits.slice(2);
  } else if (digits.length === 9) {
    national9 = digits;
  } else {
    return null;
  }

  const normalized = `+94${national9}`;
  const match = E164_SL_REGEX.exec(normalized);
  if (!match) {
    return null;
  }

  const sub = match[1]; // 9 digits: AA BBB CCCC
  const display = `+94 ${sub.slice(0, 2)} ${sub.slice(2, 5)} ${sub.slice(5)}`;

  return { normalized, display };
}
