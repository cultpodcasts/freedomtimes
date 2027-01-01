import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleRequest } from '../src/api.ts';
import { handleEmail } from '../src/email.ts';
import type { Env } from '../src/env.ts';
import { prune } from '../src/store.ts';
import { alertHtml, article, fakeMessage, PASS, rawEmail, testDb, type EmailSpec } from './helpers.ts';

const TOKEN = 'test-token-0123456789abcdef0123456789';
const NOW = new Date('2026-12-28T10:00:00.000Z');

function setup() {
	const { db, sqlite } = testDb();
	const env: Env = { DB: db, ALERTS_READ_TOKEN: TOKEN, ALERTS_FORWARD_TO: 'owner@example.com' };
	const send = async (spec: EmailSpec | string, at = NOW, size?: number) => {
		const { message, calls } = fakeMessage(typeof spec === 'string' ? spec : rawEmail(spec), size);
		await handleEmail(message, env, at);
		return calls;
	};
	const count = (table: string) => Number((sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n);
	const get = (query = '', init: RequestInit = { headers: { authorization: `Bearer ${TOKEN}` } }) =>
		handleRequest(new Request(`https://intake.example/v1/candidates${query}`, init), env);
	return { env, sqlite, send, count, get };
}

test('a story found by two alerts is one candidate with both queries, and replays change nothing', async () => {
	const { send, count, get } = setup();
	await send({});
	await send({});
	await send({
		messageId: '<m2@google.com>',
		subject: 'Google Alert - "Jesus Army"',
		html: alertHtml(article('http://example.fr/a/', 'Other headline')),
	});
	assert.equal(count('alert_messages'), 2);
	const body: any = await (await get()).json();
	assert.equal(body.candidates.length, 1);
	const [candidate] = body.candidates;
	assert.equal(candidate.url, 'https://www.example.fr/a');
	assert.equal(candidate.title, 'Une secte au tribunal');
	assert.deepEqual([...candidate.queries].sort(), ['"Jesus Army"', 'secte OR sectes']);
	assert.deepEqual([...candidate.message_ids].sort(), ['<m1@google.com>', '<m2@google.com>']);
	assert.equal(body.next_cursor, null);
	assert.equal(body.unparsed_messages, 0);
});

test('a non-ASCII encoded subject is decoded', async () => {
	const { send, get } = setup();
	const encoded = Buffer.from('Google Alert - "dérive sectaire"').toString('base64');
	await send({ subject: `=?UTF-8?B?${encoded}?=` });
	const body: any = await (await get()).json();
	assert.deepEqual(body.candidates[0].queries, ['"dérive sectaire"']);
});

test('spoofed, unauthenticated and oversized mail is rejected and stored nowhere', async () => {
	const { send, count } = setup();
	const forged: EmailSpec[] = [
		{ auth: null },
		{ auth: 'mx.cloudflare.net; spf=pass; dkim=pass; dmarc=fail header.from=google.com' },
		{ auth: 'mx.cloudflare.net; spf=pass; dkim=pass header.d=google.com' },
		{ auth: 'mx.evil.example; dmarc=pass header.from=google.com' },
		{ auth: 'mx.cloudflare.net; dmarc=fail header.from=google.com', extraHeaders: [`Authentication-Results: ${PASS}`] },
		{ auth: 'mx.cloudflare.net; spf=fail (dmarc=pass); dmarc=fail' },
		{ auth: 'mx.cloudflare.net; spf=fail smtp.mailfrom="x; dmarc=pass"; dmarc=fail' },
		{ auth: 'mx.cloudflare.net; dmarc=pass header.from=evil.example' },
		{ from: 'googlealerts-noreply@google.com.evil.example' },
		{ from: '"googlealerts-noreply@google.com" <x@evil.example>' },
		{ extraHeaders: ['From: attacker@evil.example'] },
	];
	for (const spec of forged) {
		const calls = await send(spec);
		assert.deepEqual(calls, { rejected: ['Not accepted'], forwarded: [] }, JSON.stringify(spec));
	}
	const big = await send({}, NOW, 2 * 1024 * 1024);
	assert.deepEqual(big.rejected, ['Not accepted']);
	assert.equal(count('alert_messages'), 0);
});

test('a genuine Google email replayed to alerts@ is rejected, stored nowhere and not forwarded', async () => {
	const { send, count } = setup();
	const replays: EmailSpec[] = [
		{ to: 'someone@example.org' },
		{ to: 'someone@example.org', extraHeaders: ['To: alerts@freedomtimes.news'] },
		{ to: 'alerts@freedomtimes.news, someone@example.org' },
		{ to: 'someone@example.org', subject: 'Security notice' },
	];
	for (const spec of replays) {
		assert.deepEqual(await send(spec), { rejected: ['Not accepted'], forwarded: [] }, JSON.stringify(spec));
	}
	assert.equal(count('alert_messages'), 0);
	assert.deepEqual(await send({ to: 'Alerts <ALERTS@freedomtimes.news>' }), { rejected: [], forwarded: [] });
	assert.equal(count('alert_messages'), 1);
});

test('a rejection logs which test failed', async (t) => {
	const { send } = setup();
	const lines = t.mock.method(console, 'log', () => {});
	const cases: [EmailSpec, string][] = [
		[{ extraHeaders: ['From: a@evil.example'] }, 'from_count'],
		[{ from: 'a@evil.example' }, 'from_domain'],
		[{ to: 'someone@example.org' }, 'recipient'],
		[{ auth: null }, 'no_auth_results'],
		[{ auth: 'mx.evil.example; dmarc=pass' }, 'authserv_id'],
		[{ auth: 'mx.cloudflare.net; dmarc=fail' }, 'dmarc'],
		[{ auth: 'mx.cloudflare.net; dmarc=pass header.from=evil.example' }, 'header_from'],
	];
	for (const [spec, failed] of cases) {
		await send(spec);
		assert.equal(JSON.parse(lines.mock.calls.at(-1)!.arguments[0]).failed, failed);
	}
});

test('a retry without a Message-ID is stored once although its transit headers differ', async () => {
	const { send, count } = setup();
	await send({ messageId: null, extraHeaders: ['Received: from a.example; 10:00'] });
	await send({ messageId: null, extraHeaders: ['Received: from b.example; 10:05'] });
	assert.equal(count('alert_messages'), 1);
});

test('other Google mail is forwarded, not stored', async () => {
	const { env, send, count } = setup();
	for (const spec of [
		{ from: 'Google <no-reply@accounts.google.com>', subject: 'Verify', auth: 'mx.cloudflare.net; dmarc=pass header.from=accounts.google.com' },
		{ subject: 'Google Alerts - Confirm your request' },
	]) {
		assert.deepEqual(await send(spec), { rejected: [], forwarded: ['owner@example.com'] });
	}
	// With nowhere to send it, the handler must fail so that the mail is retried, not accepted.
	delete env.ALERTS_FORWARD_TO;
	await assert.rejects(send({ subject: 'Hello' }), /ALERTS_FORWARD_TO/);
	assert.equal(count('alert_messages'), 0);
});

test('an alert with no readable links is kept as unparsed, counted, and not bounced', async () => {
	const { send, sqlite, get } = setup();
	assert.deepEqual(await send({ html: '<table><tr><td><a href="' }), { rejected: [], forwarded: [] });
	const row = sqlite.prepare('SELECT status, raw FROM alert_messages').get() as any;
	assert.equal(row.status, 'unparsed');
	assert.match(row.raw, /Google Alert - secte/);
	const body: any = await (await get()).json();
	assert.equal(body.unparsed_messages, 1);
	assert.deepEqual(body.candidates, []);
});

test('the API needs the token and has one route', async () => {
	const { env, get } = setup();
	assert.equal((await get('', {})).status, 401);
	assert.equal((await get('', { headers: { authorization: `Bearer ${TOKEN}x` } })).status, 401);
	const auth = { headers: { authorization: `Bearer ${TOKEN}` } };
	assert.equal((await get('', { ...auth, method: 'POST' })).status, 405);
	assert.equal((await handleRequest(new Request('https://intake.example/', auth), env)).status, 404);
	assert.equal((await get('?since=yesterday')).status, 400);
	assert.equal((await get('?since=2026-02-30')).status, 400);
	assert.equal((await get('?until=2027-02-29T00:00:00Z')).status, 400);
	assert.equal((await get('?since=2028-02-29')).status, 200);
	assert.equal((await get('?limit=0')).status, 400);
	assert.equal((await get('?cursor=nonsense')).status, 400);
	env.ALERTS_READ_TOKEN = 'short';
	assert.equal((await get('', { headers: { authorization: 'Bearer short' } })).status, 401);
	delete env.ALERTS_READ_TOKEN;
	assert.equal((await get()).status, 401);
});

test('since, until and the cursor walk the window without gaps or repeats', async () => {
	const { send, get } = setup();
	for (const day of [1, 2, 3]) {
		await send(
			{
				messageId: `<d${day}@google.com>`,
				html: alertHtml(article(`https://example.com/${day}a`, 'a'), article(`https://example.com/${day}b`, 'b')),
			},
			new Date(`2026-12-0${day}T06:00:00Z`),
		);
	}
	const seen: string[] = [];
	let cursor: string | null = null;
	do {
		const query: string = `?since=2026-12-02&until=2026-12-04&limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
		const body: any = await (await get(query)).json();
		seen.push(...body.candidates.map((c: any) => c.url.slice(-2)));
		cursor = body.next_cursor;
	} while (cursor);
	assert.deepEqual(seen.sort(), ['2a', '2b', '3a', '3b']);
});

test('pruning drops raw mail after 7 days and everything after 120', async () => {
	const { env, send, sqlite, count } = setup();
	await send({ messageId: '<old@google.com>', html: alertHtml(article('https://example.com/old', 'o')) }, new Date('2026-08-01T00:00:00Z'));
	await send({ messageId: '<mid@google.com>', html: alertHtml(article('https://example.com/mid', 'm')) }, new Date('2026-12-01T00:00:00Z'));
	await send({ messageId: '<new@google.com>' });
	await prune(env.DB, NOW);
	assert.equal(count('alert_candidates'), 2);
	assert.equal(count('alert_candidate_queries'), 2);
	assert.equal(count('alert_messages'), 2);
	assert.equal(Number((sqlite.prepare('SELECT COUNT(*) AS n FROM alert_messages WHERE raw IS NOT NULL').get() as any).n), 1);
});
