// Small shared helpers: dates, durations, formatting, concurrency.
// Dates that mean "a calendar day" are kept as 'YYYY-MM-DD' strings so they
// compare and sort correctly without time-zone surprises.

export const pad = (n) => String(n).padStart(2, '0');

export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function parseYmd(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(day, n) {
  const d = parseYmd(day);
  d.setDate(d.getDate() + n);
  return ymd(d);
}

export function eachDay(from, to) {
  const out = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}

export function endOfDayMs(day) {
  const d = parseYmd(day);
  d.setHours(23, 59, 59, 999);
  return d.getTime();
}

export const startOfDayMs = (day) => parseYmd(day).getTime();

/** Azure DevOps stores sprint and days-off dates as UTC midnight; keep the date part. */
export const adoDay = (s) => (s ? String(s).slice(0, 10) : null);

/** A full timestamp → the local calendar day it falls on. */
export const localDay = (iso) => ymd(new Date(iso));

const DOW = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
export const dowIndex = (name) => DOW.indexOf(String(name).toLowerCase());
export const DEFAULT_WORKING_DAYS = new Set([1, 2, 3, 4, 5]);

export function inRanges(day, ranges) {
  return (ranges || []).some((r) => day >= r.start && day <= r.end);
}

/** Working days between two days (inclusive), skipping weekends and days off. */
export function workDays(from, to, workingDays = DEFAULT_WORKING_DAYS, daysOff = []) {
  if (!from || !to) return [];
  return eachDay(from, to).filter((d) => workingDays.has(parseYmd(d).getDay()) && !inRanges(d, daysOff));
}

export function previousWorkDay(day, workingDays = DEFAULT_WORKING_DAYS, daysOff = []) {
  let d = addDays(day, -1);
  for (let i = 0; i < 14; i++) {
    if (workingDays.has(parseYmd(d).getDay()) && !inRanges(d, daysOff)) return d;
    d = addDays(d, -1);
  }
  return d;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function fmtDay(day, { weekday = false, year = false } = {}) {
  if (!day) return '';
  const d = parseYmd(day);
  let s = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  if (weekday) s = `${WEEKDAYS[d.getDay()]} ${s}`;
  if (year) s += ` ${d.getFullYear()}`;
  return s;
}

export const weekdayShort = (day) => WEEKDAYS[parseYmd(day).getDay()];

export function fmtDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function relTime(iso, now = Date.now()) {
  if (!iso) return '';
  const ms = now - new Date(iso).getTime();
  const m = Math.round(ms / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

export function ageLabel(ms) {
  const h = ms / 3600000;
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`;
  if (h < 48) return `${Math.round(h)} h`;
  return `${Math.round(h / 24)} days`;
}

export const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export function fmtHours(h, { blank = '–' } = {}) {
  if (h == null || Number.isNaN(h)) return blank;
  // Quarter hours are shown exactly (0.25h, 1.75h); anything else to one decimal.
  const exact = round2(h);
  const v = Math.round(exact * 4) / 4 === exact ? exact : Math.round(exact * 10) / 10;
  return `${v}h`;
}

/**
 * Turns what a person types into hours.
 * Accepts "1.5", "1,5", "90m", "1h 30m", "1:30", "2 hours", "0.5d" (a day is 8 hours).
 * Returns NaN when the text is not a duration.
 */
export function parseDuration(input) {
  if (typeof input === 'number') return input;
  let s = String(input ?? '').trim().toLowerCase().replace(',', '.');
  if (!s) return NaN;
  let sign = 1;
  if (s.startsWith('-')) {
    sign = -1;
    s = s.slice(1).trim();
  }
  let m = s.match(/^(\d+):(\d{1,2})$/);
  if (m) return round2(sign * (Number(m[1]) + Number(m[2]) / 60));
  if (/^\d*\.?\d+$/.test(s)) return round2(sign * parseFloat(s));
  const re = /(\d*\.?\d+)\s*(hours|hour|hrs|hr|h|minutes|minute|mins|min|m|days|day|d)/g;
  let total = 0;
  let found = false;
  while ((m = re.exec(s))) {
    found = true;
    const v = parseFloat(m[1]);
    const u = m[2][0];
    total += u === 'h' ? v : u === 'm' ? v / 60 : v * 8;
  }
  if (!found || s.replace(re, '').trim() !== '') return NaN;
  return round2(sign * total);
}

export function initials(name) {
  const parts = String(name || '?').replace(/\(.*?\)/g, '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function hashCode(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
  return Math.abs(h);
}

export function stripHtml(html) {
  return String(html || '')
    .replace(/<br\s*\/?>(\s*)/gi, '\n')
    .replace(/<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export const sum = (arr, fn = (x) => x) => arr.reduce((t, x) => t + (Number(fn(x)) || 0), 0);
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const uniq = (arr) => [...new Set(arr)];

export function groupBy(arr, keyFn) {
  const map = new Map();
  for (const x of arr) {
    const k = keyFn(x);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(x);
  }
  return map;
}

/** Runs fn over items with at most `limit` in flight. Results keep input order. */
export async function pool(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = { ok: true, value: await fn(items[i], i) };
      } catch (error) {
        results[i] = { ok: false, error };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

export function listNames(names, max = 3) {
  if (names.length <= max) return names.join(', ');
  return `${names.slice(0, max).join(', ')} and ${names.length - max} more`;
}

// Characters that make a spreadsheet read a cell as a formula, including the
// full-width forms Excel also accepts.
const FORMULA_START = /^[=+\-@\t\r＝＋－＠]/;

/**
 * One CSV cell. Numbers are written as numbers; text is quoted when needed.
 * @param {unknown} v the cell value
 * @returns {string} the encoded cell
 */
export function csvCell(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  let s = String(v ?? '');
  // SECURITY: titles and notes are typed by anyone in the project. A cell that
  // starts like a formula (=HYPERLINK(...)) would run when the export is opened
  // in Excel. A leading tab inside a quoted cell keeps it as text; OWASP gives
  // this as the form that survives Excel saving and reopening the file.
  if (FORMULA_START.test(s)) s = `\t${s}`;
  return /[",\r\n\t]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Rows to CSV text with Windows line endings.
 * @param {unknown[][]} rows
 * @returns {string}
 */
export const toCsv = (rows) => rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
