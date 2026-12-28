/**
 * URL handling for links taken from email. Nothing here fetches anything.
 *
 * The checks read the URL text only: they refuse obvious non-public targets, but a public-looking
 * name can still resolve to a private address. Whatever fetches these URLs later must check the
 * resolved address, on the first request and on every redirect.
 */
import { MAX_URL_LENGTH } from './limits.ts';

const TRACKING_PARAMS = /^(utm_.*|fbclid|gclid|dclid|msclkid|igshid|mc_cid|mc_eid)$/i;
const PRIVATE_SUFFIXES = /\.(local|localhost|internal|home|lan|arpa|test|invalid|onion)$/i;

/** Returns a parsed http(s) URL that does not name a non-public target, or null. */
export function parsePublicUrl(raw: string): URL | null {
	if (raw.length > MAX_URL_LENGTH) return null;
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return null;
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
	if (url.username || url.password || url.port) return null;
	const host = url.hostname.replace(/\.$/, '');
	// Single-label names and IP literals are never news sites. URL() has already turned
	// shorthand such as http://2130706433/ into dotted form.
	if (!host.includes('.') || host.startsWith('[') || /^[\d.]+$/.test(host)) return null;
	if (PRIVATE_SUFFIXES.test(host)) return null;
	return url;
}

/**
 * The target of a Google redirect link (https://www.google.com/url?...&url=<target>), which is
 * how Google Alerts wraps every result. Any other link (footer, share, unsubscribe) gives null.
 */
export function unwrapGoogleLink(href: string): URL | null {
	let link: URL;
	try {
		link = new URL(href);
	} catch {
		return null;
	}
	if (link.protocol !== 'https:' && link.protocol !== 'http:') return null;
	if (!/^(www\.)?google\.com$/.test(link.hostname) || link.pathname !== '/url') return null;
	const target = link.searchParams.get('url') ?? link.searchParams.get('q');
	if (!target) return null;
	const url = parsePublicUrl(target);
	if (!url) return null;
	if (/^(www\.)?google\.[a-z.]+$/.test(url.hostname) && /^\/(alerts|search|url)(\/|$)/.test(url.pathname)) {
		return null;
	}
	stripTracking(url);
	return url;
}

function stripTracking(url: URL): void {
	url.hash = '';
	// Segment by segment: editing url.searchParams would re-encode the parameters that are kept,
	// and the publisher's server may not treat the result as the same page.
	const kept = url.search
		.slice(1)
		.split('&')
		.filter((segment) => !TRACKING_PARAMS.test(new URLSearchParams(segment).keys().next().value ?? ''));
	url.search = kept.join('&');
}

/** Comparison form of a URL: ignores scheme, www./m., tracking parameters and trailing slash. */
export function normaliseForKey(url: URL): string {
	const copy = new URL(url.href);
	stripTracking(copy);
	copy.searchParams.sort();
	const host = copy.hostname.replace(/\.$/, '').replace(/^(www|m)\.(?=[^.]+\.)/, '');
	const path = copy.pathname.replace(/\/+$/, '');
	return `${host}${path}${copy.search}`;
}

export async function urlKey(url: URL): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normaliseForKey(url)));
	return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
