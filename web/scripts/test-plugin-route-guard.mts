/** Locked staging refuses anonymous EmDash plugin routes (#256). */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { authorizeReaderApiRequest } from '../src/lib/editorial-session.ts';
import { isEmDashPluginRoutePath, refuseAnonymousPluginRequest } from '../src/lib/plugin-route-guard.ts';

const anonymousSite = () => {
	const url = new URL('https://staging.freedomtimes.news/_emdash/api/plugins/newsletter/subscribe');
	const cookies = { get: () => undefined, delete: () => {} } as unknown as Parameters<
		typeof authorizeReaderApiRequest
	>[0]['cookies'];
	return authorizeReaderApiRequest({ cookies, request: new Request(url), url });
};

const refuse = (over: Partial<Parameters<typeof refuseAnonymousPluginRequest>[0]> = {}) =>
	refuseAnonymousPluginRequest({
		locked: true,
		pathname: '/_emdash/api/plugins/newsletter/subscribe',
		request: new Request('https://staging.freedomtimes.news/_emdash/api/plugins/newsletter/subscribe', { method: 'POST' }),
		isSesReportsSwitchOn: async () => false,
		hasEmDashUser: false,
		authorizeSiteSession: anonymousSite,
		...over,
	});

describe('plugin route paths', () => {
	it('matches every spelling of a plugin route', () => {
		for (const p of [
			'/_emdash/api/plugins',
			'/_emdash/api/plugins/',
			'/_emdash/api/plugins/a/b',
			'/_emdash/api/plugins/a/b/',
			'//_emdash///api//plugins/a/b',
			'/_EmDash/API/Plugins/a/b',
			'/_emdash/api/%70lugins/a/b',
			'/%5Femdash/api/plugins/a/b',
			'/_emdash/api/%252570lugins/a/b',
			'/_emdash%2Fapi%2Fplugins%2Fa%2Fb',
			'/_emdash\\api\\plugins\\a',
			'/_emdash/api/plugins/a/%E2%98%83',
			'/_emdash/api/plugins/a/100%',
		]) {
			assert.equal(isEmDashPluginRoutePath(p), true, p);
		}
	});

	it('leaves the rest of EmDash alone', () => {
		for (const p of [
			'/_emdash/api/pluginsx',
			'/_emdash/api/admin/plugins',
			'/_emdash/api/admin/plugins/newsletter/settings',
			'/_emdash/api/mcp',
			'/_emdash/api/oauth/token',
			'/_emdash/api/auth/magic-link/verify',
			'/_emdash/api/media/file/x.jpg',
			'/_emdash/api/content/posts/x/plugin-extensions/p/panel/e',
			'/_emdash/admin/plugins/newsletter',
			'/newsletter',
		]) {
			assert.equal(isEmDashPluginRoutePath(p), false, p);
		}
	});
});

describe('locked staging plugin route gate', () => {
	it('refuses an anonymous request with 401', async () => {
		const response = await refuse();
		assert.equal(response?.status, 401);
	});

	it('lets an EmDash session or bearer token user through without asking for a site session', async () => {
		const response = await refuse({
			hasEmDashUser: true,
			authorizeSiteSession: () => assert.fail('site session not needed'),
		});
		assert.equal(response, null);
	});

	it('lets a signed-in Freedom Times session through', async () => {
		assert.equal(await refuse({ authorizeSiteSession: async () => ({ displayName: 'reader' }) }), null);
	});

	it('does nothing on the public site or off the plugin routes', async () => {
		const mustNotRun = () => assert.fail('site session not needed');
		assert.equal(await refuse({ locked: false, authorizeSiteSession: mustNotRun }), null);
		assert.equal(await refuse({ pathname: '/_emdash/api/mcp', authorizeSiteSession: mustNotRun }), null);
	});

	it('is wired into the middleware ahead of the /_emdash auth bypass', () => {
		const mw = readFileSync(fileURLToPath(new URL('../src/middleware.ts', import.meta.url)), 'utf8');
		const gate = mw.indexOf('await refuseAnonymousPluginRequest({');
		assert.ok(gate > 0 && gate < mw.indexOf('if (isAuthBypassPath(path))'));
		assert.match(mw, /hasEmDashUser: Boolean\(\(context\.locals as \{ user\?: unknown \}\)\.user\)/);
		assert.match(mw, /authorizeSiteSession: \(\) => authorizeReaderApiRequest\(context\)/);
	});

	it('EmDash still resolves its user before the site middleware runs', () => {
		const integration = readFileSync(
			fileURLToPath(new URL('../node_modules/emdash/src/astro/integration/index.ts', import.meta.url)),
			'utf8',
		);
		assert.match(integration, /entrypoint: "emdash\/internal\/middleware\/auth", order: "pre"/);
	});
});
