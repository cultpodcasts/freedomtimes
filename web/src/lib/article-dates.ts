/**
 * Visible article dates and times (#221). UK format, Europe/London, with a machine-readable
 * `datetime` value for `<time>`.
 *
 * Pure functions (unit tested with tsx).
 */
import { EDITORIAL_TIME_ZONE } from './seo/article-seo';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
/** Timestamp with an explicit zone (Z or +HH:MM); midnight is judged on the UTC instant. */
const ZONED_TIMESTAMP = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[zZ]|[+-]\d{2}:?\d{2})$/;
/** SQLite-style timestamp with no zone (stored as UTC by EmDash). */
const NAIVE_TIMESTAMP = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/;

/**
 * Normalised form for parsing: a zone-less "YYYY-MM-DD HH:MM:SS" is read as UTC (not local
 * time), matching `iso()` in authors-db.ts.
 */
function normalise(value: string): string {
	const s = value.trim();
	const naive = NAIVE_TIMESTAMP.exec(s);
	return naive ? naive[1] + 'T' + naive[2] + 'Z' : s;
}

function parse(value: string | null | undefined): Date | null {
	if (typeof value !== 'string' || !value.trim()) return null;
	const d = new Date(normalise(value));
	return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * True for a timestamp at exactly 00:00:00 UTC. EmDash turns Date/epoch values into
 * `toISOString()`, so a post stored as a date only arrives as e.g. `2026-04-30T00:00:00.000Z`.
 * That midnight is not a real publish time (it would show a made-up 01:00 in BST), so such
 * values are treated as date-only.
 */
function isMidnightUtc(value: string, d: Date): boolean {
	const s = value.trim();
	if (!ZONED_TIMESTAMP.test(s) && !NAIVE_TIMESTAMP.test(s)) return false;
	return d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0 && d.getUTCMilliseconds() === 0;
}

/** True when the stored value carries a real time of day (not date-only, not midnight UTC). */
export function hasTimeOfDay(value: string | null | undefined): boolean {
	if (typeof value !== 'string' || DATE_ONLY.test(value.trim())) return false;
	const d = parse(value);
	return d !== null && !isMidnightUtc(value, d);
}

/** True when the value carries no time of day to show. */
function isDateOnly(value: string, d: Date): boolean {
	return DATE_ONLY.test(value.trim()) || isMidnightUtc(value, d);
}

/** e.g. "20 Dec 2026" (Europe/London). Unparseable values are returned as given. */
export function formatArticleDate(value: string): string {
	const d = parse(value);
	if (!d) return value;
	if (isDateOnly(value, d)) {
		return new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' }).format(d);
	}
	return new Intl.DateTimeFormat('en-GB', { timeZone: EDITORIAL_TIME_ZONE, day: '2-digit', month: 'short', year: 'numeric' }).format(d);
}

/** e.g. "21:36" (24-hour, Europe/London), or null when the value has no time of day (date-only or midnight UTC). */
export function formatArticleTime(value: string): string | null {
	if (!hasTimeOfDay(value)) return null;
	const d = parse(value)!;
	return new Intl.DateTimeFormat('en-GB', { timeZone: EDITORIAL_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
}

/** "20 Dec 2026, 21:36", or just the date when there is no time of day. */
export function formatArticleDateTime(value: string): string {
	const time = formatArticleTime(value);
	const date = formatArticleDate(value);
	return time ? `${date}, ${time}` : date;
}

/** Value for `<time datetime>`: the date alone for date-only values, else ISO 8601 UTC. */
export function articleDateTimeAttr(value: string): string {
	const d = parse(value);
	if (!d) return value;
	return isDateOnly(value, d) ? d.toISOString().slice(0, 10) : d.toISOString();
}

/** Key used to decide whether "Updated" adds anything: the displayed date and time. */
export function displayedArticleStamp(value: string): string {
	return formatArticleDateTime(value);
}
