/**
 * Visible article dates and times (#221). UK format, Europe/London, with a machine-readable
 * `datetime` value for `<time>`.
 *
 * Pure functions (unit tested with tsx).
 */
import { EDITORIAL_TIME_ZONE } from './seo/article-seo';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function parse(value: string | null | undefined): Date | null {
	if (typeof value !== 'string' || !value.trim()) return null;
	const d = new Date(value.trim());
	return Number.isNaN(d.getTime()) ? null : d;
}

/** True when the stored value carries a time of day (not a bare YYYY-MM-DD). */
export function hasTimeOfDay(value: string | null | undefined): boolean {
	return typeof value === 'string' && !DATE_ONLY.test(value.trim()) && parse(value) !== null;
}

/** e.g. "20 Dec 2026" (Europe/London). Unparseable values are returned as given. */
export function formatArticleDate(value: string): string {
	const d = parse(value);
	if (!d) return value;
	if (DATE_ONLY.test(value.trim())) {
		return new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' }).format(d);
	}
	return new Intl.DateTimeFormat('en-GB', { timeZone: EDITORIAL_TIME_ZONE, day: '2-digit', month: 'short', year: 'numeric' }).format(d);
}

/** e.g. "21:36" (24-hour, Europe/London), or null when the value has no time of day. */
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
	return DATE_ONLY.test(value.trim()) ? value.trim() : d.toISOString();
}

/** Key used to decide whether "Updated" adds anything: the displayed date and time. */
export function displayedArticleStamp(value: string): string {
	return formatArticleDateTime(value);
}
