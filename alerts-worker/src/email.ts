/** The email() handler: check size and sender, then parse and store, or pass Google's own notices on. */
import PostalMime, { type Email } from 'postal-mime';
import type { Env } from './env.ts';
import { cleanText, MAX_EMAIL_BYTES, MAX_MESSAGE_ID } from './limits.ts';
import { parseAlertHtml, queryFromSubject, type AlertResult } from './parse-alert.ts';
import { ALERTS_SENDER, checkGoogleSender } from './sender.ts';
import { storeMessage } from './store.ts';

/** Logs carry outcomes and counts only, never addresses, subjects or content. */
function log(event: string, detail: Record<string, unknown> = {}): void {
	console.log(JSON.stringify({ event, ...detail }));
}

export async function handleEmail(message: ForwardableEmailMessage, env: Env, now = new Date()): Promise<void> {
	if (message.rawSize > MAX_EMAIL_BYTES) {
		log('rejected', { reason: 'too_large', bytes: message.rawSize });
		message.setReject('Not accepted');
		return;
	}
	const raw = new Uint8Array(await new Response(message.raw).arrayBuffer());

	let email;
	try {
		email = await PostalMime.parse(raw);
	} catch {
		log('rejected', { reason: 'unreadable' });
		message.setReject('Not accepted');
		return;
	}

	const { address: sender, failure } = checkGoogleSender(email, message.to);
	if (!sender) {
		log('rejected', { reason: 'not_authenticated_google', failed: failure });
		message.setReject('Not accepted');
		return;
	}

	const query = sender === ALERTS_SENDER ? queryFromSubject(email.subject ?? '') : null;
	if (!query) {
		// Account codes, confirmation links, security notices: a person has to see these.
		if (!env.ALERTS_FORWARD_TO) {
			// Returning would accept and lose it. Throwing gives a temporary failure, so it is retried.
			log('deferred', { reason: 'no_forward_address' });
			throw new Error('ALERTS_FORWARD_TO is not set');
		}
		await message.forward(env.ALERTS_FORWARD_TO);
		log('forwarded');
		return;
	}

	const messageId = cleanText(email.messageId ?? '', MAX_MESSAGE_ID) || (await contentId(email));

	// A bad body must not bounce the mail: it is stored as 'unparsed' with its raw text.
	let results: AlertResult[] = [];
	try {
		results = parseAlertHtml(email.html ?? '');
	} catch {
		log('parse_failed');
	}

	// Database errors are left to propagate: the sender gets a temporary failure and retries.
	const stored = await storeMessage(env.DB, {
		messageId,
		receivedAt: now.toISOString(),
		query,
		// D1 rows stop at 2 MB; alerts are far smaller than this cut.
		raw: new TextDecoder().decode(raw).slice(0, 600_000),
		results,
	});
	log(stored ? 'stored' : 'duplicate', { results: results.length });
}

/** For mail without a Message-ID. Not the raw bytes: Received and other headers differ on a retry. */
async function contentId(email: Email): Promise<string> {
	const stable = JSON.stringify([email.subject, email.date, email.html]);
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(stable));
	return `sha256:${Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')}`;
}
