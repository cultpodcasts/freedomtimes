/** The testing switch that lets SNS post SES reports to locked staging (#295). */
import './lib/register-cloudflare-workers.mjs';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, it } from 'node:test';

import { SignJWT } from 'jose';

import {
	FEATURE_SWITCHES,
	getFeatureSwitchDefinition,
	isFeatureSwitchAvailable,
	parseOverride,
	resolveBaseSwitch,
	SES_REPORTS_SWITCH,
	SES_REPORTS_SWITCH_MS,
} from '../src/lib/feature-switches.ts';

const CLIENT_SECRET_BYTES = new TextEncoder().encode('test-client-secret-for-hs256-signing');

const kv = new Map<string, string>();
let kvDown = false;
const { env: stubEnv } = (await import('./lib/cloudflare-workers-stub.mjs')) as unknown as {
	env: Record<string, unknown>;
};
Object.assign(stubEnv, {
	AUTH0_DOMAIN: 'auth.example.test',
	AUTH0_CLIENT_ID: 'test-client',
	AUTH0_CLIENT_SECRET: Buffer.from(CLIENT_SECRET_BYTES).toString('base64url'),
	AUTH0_API_AUDIENCE: 'https://api.example.test',
	SITE_ACCESS_MODE: 'locked',
	COOKIE_BASE_DOMAIN: '',
	SESSION: {
		get: async (key: string) => {
			if (kvDown) throw new Error('KV down');
			return kv.get(key) ?? null;
		},
		put: async (key: string, value: string) => void kv.set(key, value),
		delete: async (key: string) => void kv.delete(key),
	},
});

const { getFeatureSwitchState } = await import('../src/lib/feature-switches-server.ts');
const { listFeatureSwitchesForAdmin } = await import('../src/lib/feature-switch-admin.ts');
const { isSesReportRequest, refuseAnonymousPluginRequest } = await import('../src/lib/plugin-route-guard.ts');
const api = await import('../src/pages/api/admin/feature-switches.ts');

const definition = getFeatureSwitchDefinition(SES_REPORTS_SWITCH)!;
const NOW = Date.parse('2026-12-31T12:00:00.000Z');
const override = (expiresAt?: string, enabled = true) => ({ enabled, by: 'Admin', at: '2026-12-31T11:00:00.000Z', expiresAt });
const isOn = (o: ReturnType<typeof override> | null, env?: string) => resolveBaseSwitch(definition, env, o, NOW).enabled;
const inMs = (ms: number) => new Date(NOW + ms).toISOString();

const SITE = 'https://staging.freedomtimes.news';
const PATH = '/_emdash/api/plugins/emdash-newsletter/email-events';
const EXACT = `${SITE}${PATH}?transport=ses`;

beforeEach(() => {
	kv.clear();
	kvDown = false;
	stubEnv.SITE_ACCESS_MODE = 'locked';
	delete stubEnv.STAGING_SES_REPORTS;
});

describe('SES reports switch state', () => {
	it('lasts 24 hours and is for the locked site only', () => {
		assert.equal(SES_REPORTS_SWITCH_MS, 86_400_000);
		assert.equal(definition.defaultEnabled, false);
		assert.equal(isFeatureSwitchAvailable(definition, true), true);
		assert.equal(isFeatureSwitchAvailable(definition, false), false);
		assert.equal(isFeatureSwitchAvailable(FEATURE_SWITCHES[0], false), true);
	});

	it('is off unless an unexpired admin override says on', () => {
		assert.equal(isOn(null), false);
		assert.equal(isOn(null, 'on'), false, 'a Worker var cannot open it');
		assert.equal(isOn(override(inMs(1000))), true);
		assert.equal(isOn(override(inMs(SES_REPORTS_SWITCH_MS))), true);
		assert.equal(isOn(override(inMs(1000), false)), false);
		assert.equal(isOn(override(inMs(0))), false, 'expired');
		assert.equal(isOn(override(inMs(-1000))), false);
		assert.equal(isOn(override(inMs(SES_REPORTS_SWITCH_MS + 1))), false, 'further away than allowed');
		assert.equal(isOn(override(undefined)), false, 'no expiry');
		assert.equal(isOn(override('not a date')), false);
		assert.equal(parseOverride('{"enabled":true,"expiresAt":123}')?.expiresAt, undefined);
		assert.equal(parseOverride('not json'), null);
	});

	it('reads off when KV cannot be read, and sees a change at once (not cached)', async () => {
		const state = async () => (await getFeatureSwitchState(SES_REPORTS_SWITCH)).enabled;
		const key = `ft-feature-switch:v1:${SES_REPORTS_SWITCH}`;
		kv.set(key, JSON.stringify({ enabled: true, by: 'a', at: '', expiresAt: new Date(Date.now() + 60_000).toISOString() }));
		assert.equal(await state(), true);
		kvDown = true;
		assert.equal(await state(), false);
		kvDown = false;
		kv.delete(key);
		assert.equal(await state(), false);
	});
});

describe('the one anonymous request', () => {
	const refuse = (url: string, method = 'POST', on: () => Promise<boolean> = async () => true, pathname = new URL(url).pathname) =>
		refuseAnonymousPluginRequest({
			locked: true,
			pathname,
			// The raw string: a Request would tidy some of these spellings before the check saw them.
			request: { method, url },
			isSesReportsSwitchOn: on,
			hasEmDashUser: false,
			authorizeSiteSession: async () => new Response(null, { status: 401 }),
		});

	it('passes only while the switch is on', async () => {
		assert.equal(await refuse(EXACT), null);
		assert.equal((await refuse(EXACT, 'POST', async () => false))?.status, 401);
		assert.equal((await refuse(EXACT, 'POST', async () => assert.fail('unreadable')))?.status, 401);
		assert.equal((await refuse(EXACT, 'POST', async () => 'on' as unknown as boolean))?.status, 401);
	});

	it('refuses every other method', async () => {
		for (const method of ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'post']) {
			assert.equal((await refuse(EXACT, method))?.status, 401, method);
		}
	});

	it('refuses other routes, spellings, encodings and query strings', async () => {
		const urls = [
			`${SITE}${PATH}`,
			`${SITE}${PATH}?`,
			`${SITE}${PATH}/?transport=ses`,
			`${SITE}${PATH}x?transport=ses`,
			`${SITE}${PATH}/extra?transport=ses`,
			`${SITE}/${PATH}?transport=ses`,
			`${SITE}${PATH.replace('/api/', '/api//')}?transport=ses`,
			`${SITE}${PATH.toUpperCase()}?transport=ses`,
			`${SITE}${PATH.replace('email-events', 'Email-Events')}?transport=ses`,
			`${SITE}${PATH.replace('email-events', 'email%2Devents')}?transport=ses`,
			`${SITE}${PATH.replace('/email-events', '%2Femail-events')}?transport=ses`,
			`${SITE}${PATH.replace('email-events', '%65mail-events')}?transport=ses`,
			`${SITE}${PATH.replace('email-events', 'signup/../email-events')}?transport=ses`,
			`${SITE}${PATH.replace('/email-events', '\\email-events')}?transport=ses`,
			`${SITE}/_emdash/api/plugins/emdash-newsletter/signup?transport=ses`,
			`${SITE}/_emdash/api/plugins/emdash-newsletter/unsubscribe?transport=ses`,
			`${SITE}/_emdash/api/plugins/other/email-events?transport=ses`,
			`${SITE}${PATH}?transport=postmark`,
			`${SITE}${PATH}?transport=resend`,
			`${SITE}${PATH}?transport=SES`,
			`${SITE}${PATH}?Transport=ses`,
			`${SITE}${PATH}?transport=%73es`,
			`${SITE}${PATH}?tran%73port=ses`,
			`${SITE}${PATH}?transport=ses%00`,
			`${SITE}${PATH}?transport=ses+`,
			`${SITE}${PATH}?transport=ses&`,
			`${SITE}${PATH}?transport=ses&transport=ses`,
			`${SITE}${PATH}?transport=ses&transport=postmark`,
			`${SITE}${PATH}?transport=postmark&transport=ses`,
			`${SITE}${PATH}?transport=ses&x=1`,
			`${SITE}${PATH}?x=1&transport=ses`,
			`${SITE}${PATH}?transport=ses;transport=postmark`,
			`${SITE}${PATH}??transport=ses`,
			`${SITE}${PATH}%3Ftransport=ses`,
		];
		for (const url of urls) {
			for (const pathname of [new URL(url).pathname, PATH]) {
				assert.equal((await refuse(url, 'POST', async () => true, pathname))?.status, 401, `${url} as ${pathname}`);
			}
		}
		assert.equal(isSesReportRequest({ method: 'POST', url: EXACT }, `${PATH}/`), false);
	});
});

describe('middleware wiring', () => {
	it('asks the switch, and hands the guard the request as sent', () => {
		const mw = readFileSync(new URL('../src/middleware.ts', import.meta.url), 'utf8');
		assert.match(mw, /request: context\.request,\s+isSesReportsSwitchOn: async \(\) => \(await getFeatureSwitchState\(SES_REPORTS_SWITCH\)\)\.enabled,/);
	});
});

describe('who can switch it', () => {
	const idToken = (roles: string[]) =>
		new SignJWT({ roles })
			.setProtectedHeader({ alg: 'HS256' })
			.setIssuer('https://auth.example.test/')
			.setAudience('test-client')
			.setSubject('auth0|test')
			.setIssuedAt()
			.setExpirationTime('1h')
			.sign(CLIENT_SECRET_BYTES);

	const post = async (opts: { cookies?: Record<string, string>; headers?: Record<string, string>; action?: string }) => {
		const url = new URL(`${SITE}/api/admin/feature-switches`);
		const cookies = opts.cookies ?? {};
		return api.POST({
			url,
			request: new Request(url, {
				method: 'POST',
				headers: { 'content-type': 'application/json', ...opts.headers },
				body: JSON.stringify({ name: SES_REPORTS_SWITCH, action: opts.action ?? 'enable' }),
			}),
			cookies: {
				get: (name: string) => (name in cookies ? { value: cookies[name] } : undefined),
				set: () => {},
				delete: () => {},
			},
		} as never);
	};
	const admin = async () => ({ ft_session_staging: await idToken(['admin']), ft_csrf_staging: 'c1' });

	it('a signed-in admin with the CSRF token opens it for 24 hours, and can close it', async () => {
		const before = Date.now();
		const response = await post({ cookies: await admin(), headers: { 'x-csrf-token': 'c1' } });
		assert.equal(response.status, 200);
		const { state } = (await response.json()) as { state: { enabled: boolean; override: { expiresAt: string } } };
		assert.equal(state.enabled, true);
		const lasts = Date.parse(state.override.expiresAt) - before;
		assert.ok(lasts > SES_REPORTS_SWITCH_MS - 5000 && lasts <= SES_REPORTS_SWITCH_MS + 5000);
		const off = await post({ cookies: await admin(), headers: { 'x-csrf-token': 'c1' }, action: 'disable' });
		assert.equal(((await off.json()) as { state: { enabled: boolean } }).state.enabled, false);
	});

	it('refuses a bearer token, a missing or wrong CSRF token, and a non-admin', async () => {
		const bearer = `Bearer ${await idToken(['admin'])}`;
		assert.equal((await post({ headers: { authorization: bearer } })).status, 401);
		assert.equal((await post({ cookies: await admin() })).status, 403);
		assert.equal((await post({ cookies: await admin(), headers: { 'x-csrf-token': 'other' } })).status, 403);
		const editor = { ft_session_staging: await idToken(['editor']), ft_csrf_staging: 'c1' };
		assert.equal((await post({ cookies: editor, headers: { 'x-csrf-token': 'c1' } })).status, 403);
		assert.equal(kv.size, 0, 'nothing was written');
	});

	it('is absent on the public site', async () => {
		stubEnv.SITE_ACCESS_MODE = 'public';
		// The public site reads the unsuffixed cookie names (#332).
		const cookies = { ft_session: await idToken(['admin']), ft_csrf: 'c1' };
		const response = await post({ cookies, headers: { 'x-csrf-token': 'c1' } });
		assert.equal(response.status, 404);
		assert.equal(kv.size, 0);
		const names = (await listFeatureSwitchesForAdmin()).map((row) => row.state.name);
		assert.ok(!names.includes(SES_REPORTS_SWITCH));
		assert.ok(names.includes('notifications'));
	});
});
