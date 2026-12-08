// Feet-and-inches parsing and formatting. All values in inches.

const PRIME_FT = /[’′‘`´]/g;
const PRIME_IN = /[”″“]|''/g;

export function normalizeDimText(text: string): string {
  return text
    .replace(PRIME_IN, '"')
    .replace(PRIME_FT, "'")
    .replace(/\s+/g, ' ')
    .replace(/\s*-\s*/g, '-')
    .trim();
}

function frac(whole: string | undefined, num: string | undefined, den: string | undefined): number {
  let v = whole ? parseFloat(whole) : 0;
  if (num && den && parseFloat(den) !== 0) v += parseFloat(num) / parseFloat(den);
  return v;
}

export type DefaultUnit = 'ft' | 'in';

/** Parse a single length such as 12'-6", 12' 6", 12'6, 12-6, 3'-4 1/2", 30', 8", 1/2". Returns inches or null. */
export function parseLength(input: string, defaultUnit: DefaultUnit = 'ft'): number | null {
  if (!input) return null;
  let t = normalizeDimText(input).toLowerCase();
  t = t.replace(/feet|foot|ft\.?/g, "'").replace(/inches|inch|in\.?(?![a-z])/g, '"');
  t = t.replace(/\s*'\s*/g, "'").replace(/\s*"\s*/g, '"').trim();
  if (!t || t.includes('?')) return null;

  // feet with optional inches + fraction: 12'-6 1/2"  12'6"  12'-6  12'
  let m = t.match(/^(\d+(?:\.\d+)?)'(?:-?(\d+(?:\.\d+)?)?(?:[ -](\d+)\/(\d+))?(?:(\d+)\/(\d+))?"?)?$/);
  if (m) {
    const ft = parseFloat(m[1]);
    let inch = m[2] ? parseFloat(m[2]) : 0;
    if (m[3] && m[4]) inch += parseFloat(m[3]) / parseFloat(m[4]);
    if (m[5] && m[6] && !m[2]) inch += parseFloat(m[5]) / parseFloat(m[6]);
    return ft * 12 + inch;
  }
  // 12-6 or 12-6 1/2 (feet-inches without marks)
  m = t.match(/^(\d+)-(\d+(?:\.\d+)?)(?:[ ](\d+)\/(\d+))?$/);
  if (m) return parseFloat(m[1]) * 12 + frac(m[2], m[3], m[4]);
  // inches: 8"  4 1/2"  1/2"
  m = t.match(/^(?:(\d+(?:\.\d+)?)[ -]?)?(?:(\d+)\/(\d+))?"$/);
  if (m && (m[1] || m[2])) return frac(m[1], m[2], m[3]);
  // "12 6" typed as feet then inches (only when feet is the default and inches < 12)
  m = t.match(/^(\d+) (\d+(?:\.\d+)?)$/);
  if (m && defaultUnit === 'ft' && parseFloat(m[2]) < 12) return parseFloat(m[1]) * 12 + parseFloat(m[2]);
  // bare number (optionally with fraction): use the default unit
  m = t.match(/^(\d+(?:\.\d+)?)(?:[ ](\d+)\/(\d+))?$/);
  if (m) {
    const v = frac(m[1], m[2], m[3]);
    return defaultUnit === 'ft' ? v * 12 : v;
  }
  return null;
}

export interface ParsedDim {
  kind: 'length' | 'pair' | 'unknown' | 'invalid';
  value?: number;
  pair?: [number | null, number | null];
}

/** Parse a dimension annotation: single length, a "12x14" room size, or "?" */
export function parseDimText(text: string, defaultUnit: DefaultUnit = 'ft'): ParsedDim {
  const t = normalizeDimText(text);
  if (!t) return { kind: 'invalid' };
  if (/^\?+$/.test(t)) return { kind: 'unknown' };
  const parts = t.split(/\s*[x×X]\s*/);
  if (parts.length === 2 && parts[0] && parts[1]) {
    const a = parseLength(parts[0], defaultUnit);
    const b = parseLength(parts[1], defaultUnit);
    if (a !== null || b !== null) return { kind: 'pair', pair: [a, b] };
  }
  const v = parseLength(t, defaultUnit);
  if (v === null) return t.includes('?') ? { kind: 'unknown' } : { kind: 'invalid' };
  return { kind: 'length', value: v };
}

/**
 * Parse an opening size: a size code (2868 = 2'-8" x 6'-8", 3050 = 3'-0" x 5'-0"),
 * "36\" door", "30x80", "3'-0\" x 6'-8\"". Returns {w, h?} in inches or null.
 */
export function parseOpeningSize(text: string): { w: number; h?: number } | null {
  if (!text) return null;
  const t = normalizeDimText(text).toLowerCase().replace(/(door|window|dr|wdw|win|pocket|bifold|swing)/g, '').trim();
  let m = t.match(/^(\d)(\d)(\d)(\d)$/);
  if (m) return { w: +m[1] * 12 + +m[2], h: +m[3] * 12 + +m[4] };
  m = t.match(/^(\d)(\d)(\d)(\d{2})$/); // e.g. 30610 = 3'-0" x 6'-10"
  if (m && +m[4] < 12) return { w: +m[1] * 12 + +m[2], h: +m[3] * 12 + +m[4] };
  const p = parseDimText(t, 'in');
  if (p.kind === 'pair' && p.pair && p.pair[0]) return { w: p.pair[0], h: p.pair[1] ?? undefined };
  if (p.kind === 'length' && p.value) return { w: p.value };
  return null;
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/** Format inches as architectural feet-inches, rounded to 1/denominator inch. */
export function formatFtIn(inches: number, denominator = 8, opts: { inchesOnlyBelowFoot?: boolean } = {}): string {
  if (!isFinite(inches)) return '?';
  const neg = inches < 0;
  let total = Math.round(Math.abs(inches) * denominator); // in 1/den units
  let ft = Math.floor(total / (12 * denominator));
  total -= ft * 12 * denominator;
  let whole = Math.floor(total / denominator);
  let num = total - whole * denominator;
  if (whole === 12) {
    ft += 1;
    whole = 0;
  }
  let fracStr = '';
  if (num > 0) {
    const g = gcd(num, denominator);
    fracStr = ` ${num / g}/${denominator / g}`;
  }
  const sign = neg ? '-' : '';
  if (ft === 0 && opts.inchesOnlyBelowFoot !== false) return whole === 0 && fracStr ? `${sign}${fracStr.trim()}"` : `${sign}${whole}${fracStr}"`;
  return `${sign}${ft}'-${whole}${fracStr}"`;
}

/** Inches-only format, e.g. 34 1/2" (used on cabinet and detail drawings). */
export function formatInches(inches: number, denominator = 8): string {
  const total = Math.round(inches * denominator);
  const whole = Math.floor(total / denominator);
  const num = total - whole * denominator;
  if (!num) return `${whole}"`;
  const g = gcd(num, denominator);
  return whole ? `${whole} ${num / g}/${denominator / g}"` : `${num / g}/${denominator / g}"`;
}

export function formatArea(sqIn: number): string {
  return `${Math.round(sqIn / 144).toLocaleString('en-US')} SF`;
}

export function roundTo(v: number, step: number): number {
  return Math.round(v / step) * step;
}
