import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { removeRefusedSignIn } from '../src/lib/refused-sign-in';
import {
	addStaffInvite,
	isEmailInvited,
	listStaffInvites,
	normalizeInviteEmail,
	removeStaffInvite,
	STAFF_INVITE_KEY_PREFIX,
	type InviteKv,
} from '../src/lib/staff-invites';
import { isStaffSignInConfirmed, renderStaffSignInWarningHtml } from '../src/lib/staff-sign-in-warning';

const credential = { domain: 'tenant.example', clientId: 'id', clientSecret: 'secret' };
const subject = 'google-oauth2|123';

function fakeAuth0(options: { roles?: unknown; user?: unknown; fail?: string } = {}) {
	const calls: string[] = [];
	const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		const step =
			init?.method === 'DELETE' ? 'delete' : url.endsWith('/oauth/token') ? 'token' : url.endsWith('/roles') ? 'roles' : 'user';
		calls.push(step);
		if (options.fail === step) return new Response('Person@example.com', { status: 500 });
		if (step === 'token') return Response.json({ access_token: 'token' });
		if (step === 'roles') return Response.json(options.roles ?? []);
		if (step === 'delete') return new Response(null, { status: 204 });
		return Response.json(options.user ?? { email: 'Person@example.com', email_verified: true });
	}) as typeof fetch;
	return { calls, fetchImpl };
}

const run = (auth0: ReturnType<typeof fakeAuth0>, invited: string[] = []) =>
	removeRefusedSignIn({
		subject,
		credential,
		isInvited: async (email) => invited.includes(email.toLowerCase()),
		fetch: auth0.fetchImpl,
	});

describe('refused sign-in account records (#373)', () => {
	it('deletes an account with no role and no invitation', async () => {
		const auth0 = fakeAuth0();
		assert.equal((await run(auth0)).outcome, 'deleted');
		assert.deepEqual(auth0.calls, ['token', 'roles', 'user', 'delete']);
	});

	it('keeps any account with a role, including staging-reader', async () => {
		const auth0 = fakeAuth0({ roles: [{ name: 'staging-reader' }] });
		assert.equal((await run(auth0)).outcome, 'kept-has-role');
		assert.ok(!auth0.calls.includes('delete'));
	});

	it('keeps an invited address, but not on an unverified one', async () => {
		assert.equal((await run(fakeAuth0(), ['person@example.com'])).outcome, 'kept-invited');
		const unverified = fakeAuth0({ user: { email: 'person@example.com', email_verified: false } });
		assert.equal((await run(unverified, ['person@example.com'])).outcome, 'deleted');
	});

	it('keeps the record on any failure, without identifying data in the result', async () => {
		for (const fail of ['token', 'roles', 'user', 'delete']) {
			const result = await run(fakeAuth0({ fail }));
			assert.deepEqual(result, { outcome: 'kept-error', error: `${fail}: HTTP 500` });
		}
		assert.equal((await run(fakeAuth0({ roles: { error: 'x' } }))).outcome, 'kept-error');
		const auth0 = fakeAuth0();
		const result = await removeRefusedSignIn({
			subject,
			credential,
			isInvited: async () => {
				throw new Error('KV down');
			},
			fetch: auth0.fetchImpl,
		});
		assert.equal(result.outcome, 'kept-error');
		assert.ok(!auth0.calls.includes('delete'));
	});

	it('does nothing without a credential or for another connection', async () => {
		const auth0 = fakeAuth0();
		const isInvited = async () => false;
		assert.equal(
			(await removeRefusedSignIn({ subject, credential: null, isInvited, fetch: auth0.fetchImpl })).outcome,
			'kept-not-configured',
		);
		assert.equal(
			(await removeRefusedSignIn({ subject: 'auth0|1', credential, isInvited, fetch: auth0.fetchImpl })).outcome,
			'kept-not-google',
		);
		assert.deepEqual(auth0.calls, []);
	});
});

function memoryKv(): InviteKv {
	const store = new Map<string, string>();
	return {
		get: async (key) => store.get(key) ?? null,
		put: async (key, value) => void store.set(key, value),
		delete: async (key) => void store.delete(key),
		// One key per page, to exercise the cursor.
		list: async ({ prefix, cursor }) => {
			const names = [...store.keys()].filter((name) => name.startsWith(prefix));
			const at = Number(cursor ?? 0);
			return {
				keys: names.slice(at, at + 1).map((name) => ({ name })),
				list_complete: at + 1 >= names.length,
				cursor: String(at + 1),
			};
		},
	};
}

describe('staff invite list (#373)', () => {
	it('normalizes addresses and rejects anything else', () => {
		assert.equal(normalizeInviteEmail('  Person@Example.COM '), 'person@example.com');
		for (const value of ['', 'person', 'a@b', 'a@b.c, d@e.f', 12, null]) {
			assert.equal(normalizeInviteEmail(value), null);
		}
	});

	it('adds, finds, lists and removes addresses', async () => {
		const kv = memoryKv();
		await kv.put('page-cache:other', '1');
		for (const email of ['b@example.com', 'a@example.com']) {
			await addStaffInvite(kv, { email, addedAt: '2027-01-01T00:00:00Z', addedBy: 'admin' });
		}
		assert.equal(await isEmailInvited(kv, 'A@Example.com'), true);
		assert.deepEqual((await listStaffInvites(kv)).map((i) => i.email), ['a@example.com', 'b@example.com']);
		await removeStaffInvite(kv, 'a@example.com');
		assert.equal(await isEmailInvited(kv, 'a@example.com'), false);
		assert.equal(await kv.get(`${STAFF_INVITE_KEY_PREFIX}b@example.com`) !== null, true);
	});
});

describe('staff-only warning (#373)', () => {
	it('starts sign-in only from the continue link', () => {
		assert.equal(isStaffSignInConfirmed(new URL('https://example.test/auth/login?next=/x')), false);
		assert.equal(isStaffSignInConfirmed(new URL('https://example.test/auth/login?staff=1')), true);
	});

	it('keeps next and native, and goes back to the page unless it is staff only', () => {
		const article = renderStaffSignInWarningHtml({ next: '/posts/a', native: true });
		assert.match(article, /href="\/auth\/login\?staff=1&amp;native=1&amp;next=%2Fposts%2Fa"/);
		assert.match(article, /class="back" href="\/posts\/a"/);
		assert.match(article, /native-shell-bridge\.js/);
		assert.match(renderStaffSignInWarningHtml({ next: '/admin/tips' }), /class="back" href="\/"/);
		assert.match(renderStaffSignInWarningHtml({ next: '/signed-in' }), /class="back" href="\/"/);
		assert.match(renderStaffSignInWarningHtml({ next: 'https://evil.example' }), /class="back" href="\/"/);
	});
});
