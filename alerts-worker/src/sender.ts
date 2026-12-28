/**
 * Sender checks. alerts@ can be written to by anyone, so a message is only believed when the
 * receiving mail server says it passed DMARC for Google AND Google addressed it to us. DMARC alone
 * is not enough: any genuine Google email can be re-sent to alerts@ and its DKIM still passes, so
 * the signed To header must name the address it was delivered to.
 *
 * Cloudflare prepends its own Authentication-Results header before the Worker runs. Only the
 * FIRST one is read: later ones may have been written by the sender.
 * https://developers.cloudflare.com/email-service/api/route-emails/email-handler/
 */
import type { Email } from 'postal-mime';

export const ALERTS_SENDER = 'googlealerts-noreply@google.com';
const GOOGLE_DOMAINS = new Set(['google.com', 'accounts.google.com']);

export type SenderFailure =
	| 'from_count'
	| 'from_domain'
	| 'recipient'
	| 'no_auth_results'
	| 'authserv_id'
	| 'dmarc'
	| 'header_from';

/** `failure` names the test that failed and holds no part of the message, so it can be logged. */
export type SenderCheck = { address: string; failure?: never } | { address?: never; failure: SenderFailure };

/** Accepts DMARC-authenticated Google mail addressed to `recipient`; gives the lower-cased From. */
export function checkGoogleSender(email: Email, recipient: string): SenderCheck {
	const count = (key: string) => email.headers.filter((h) => h.key === key).length;
	if (count('from') !== 1) return { failure: 'from_count' };
	const address = email.from && 'address' in email.from ? email.from.address?.toLowerCase() : undefined;
	const parts = address?.split('@');
	if (!address || parts?.length !== 2 || !GOOGLE_DOMAINS.has(parts[1])) return { failure: 'from_domain' };

	// Counted as headers because the parser merges repeated To fields, and one can be prepended.
	const to = email.to ?? [];
	if (count('to') !== 1 || to.length !== 1 || to[0].address?.toLowerCase() !== recipient.toLowerCase()) {
		return { failure: 'recipient' };
	}

	const first = email.headers.find((h) => h.key === 'authentication-results');
	if (!first) return { failure: 'no_auth_results' };
	// Drop comments and quoted strings so nothing inside them can read as a result.
	const value = first.value
		.replace(/"(\\.|[^"\\])*"/g, '""')
		.replace(/\((\\.|[^()\\])*\)/g, ' ')
		.toLowerCase();
	const [authservId, ...results] = value.split(';').map((s) => s.trim());
	if (authservId.split(/\s+/)[0] !== 'mx.cloudflare.net') return { failure: 'authserv_id' };

	const dmarc = results.filter((r) => /^dmarc\s*=/.test(r));
	if (dmarc.length !== 1 || !/^dmarc\s*=\s*pass(\s|$)/.test(dmarc[0])) return { failure: 'dmarc' };
	const headerFrom = /\sheader\.from\s*=\s*([^\s]+)/.exec(dmarc[0])?.[1];
	if (headerFrom && headerFrom !== parts[1] && headerFrom !== 'google.com') return { failure: 'header_from' };
	return { address };
}
