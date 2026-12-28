/**
 * Sender checks. alerts@ can be written to by anyone, so a message is only believed when the
 * receiving mail server says it passed DMARC for Google.
 *
 * Cloudflare prepends its own Authentication-Results header before the Worker runs. Only the
 * FIRST one is read: later ones may have been written by the sender.
 * https://developers.cloudflare.com/email-service/api/route-emails/email-handler/
 */
import type { Email } from 'postal-mime';

export const ALERTS_SENDER = 'googlealerts-noreply@google.com';
const GOOGLE_DOMAINS = new Set(['google.com', 'accounts.google.com']);

/** The lower-cased From address if the message is DMARC-authenticated Google mail, else null. */
export function authenticatedGoogleSender(email: Email): string | null {
	if (email.headers.filter((h) => h.key === 'from').length !== 1) return null;
	const address = email.from && 'address' in email.from ? email.from.address?.toLowerCase() : undefined;
	if (!address) return null;
	const parts = address.split('@');
	if (parts.length !== 2 || !GOOGLE_DOMAINS.has(parts[1])) return null;

	const first = email.headers.find((h) => h.key === 'authentication-results');
	if (!first) return null;
	// Drop comments and quoted strings so nothing inside them can read as a result.
	const value = first.value
		.replace(/"(\\.|[^"\\])*"/g, '""')
		.replace(/\((\\.|[^()\\])*\)/g, ' ')
		.toLowerCase();
	const [authservId, ...results] = value.split(';').map((s) => s.trim());
	if (authservId.split(/\s+/)[0] !== 'mx.cloudflare.net') return null;

	const dmarc = results.filter((r) => /^dmarc\s*=/.test(r));
	if (dmarc.length !== 1 || !/^dmarc\s*=\s*pass(\s|$)/.test(dmarc[0])) return null;
	const headerFrom = /\sheader\.from\s*=\s*([^\s]+)/.exec(dmarc[0])?.[1];
	if (headerFrom && headerFrom !== parts[1] && headerFrom !== 'google.com') return null;
	return address;
}
