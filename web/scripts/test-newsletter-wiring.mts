/** The newsletter is built into staging only, and /newsletter needs a session (#256). */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { newsletterSignupFormResponse } from '../src/newsletter/signup-form.ts';
import { sanitizeReturnToPath } from '../src/lib/auth-return-to.ts';
import { requireReaderPageSession } from '../src/lib/editorial-session.ts';
import { secureAccessWallResponse } from '../src/lib/secure-access-wall.ts';

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

describe('newsletter wiring', () => {
	it('registers the plugin and the page only when the build sets FT_NEWSLETTER=on', () => {
		const config = read('../astro.config.ts');
		assert.match(config, /FT_NEWSLETTER \?\? ''\)\.trim\(\)\.toLowerCase\(\) === 'on'/);
		assert.match(config, /\.\.\.\(newsletterEnabled\s+\? \[newsletter\(/);
		assert.match(config, /\.\.\.\(newsletterEnabled\s+\? \[\s+\{\s+name: 'freedomtimes-newsletter-page'/);
	});

	it('links to the signup page from the footer only in builds that have it', () => {
		assert.match(
			read('../astro.config.ts'),
			/define: \{ 'import\.meta\.env\.FT_NEWSLETTER_ENABLED': JSON\.stringify\(newsletterEnabled\) \}/,
		);
		const footer = read('../src/components/Footer.astro');
		assert.match(footer, /const newsletterEnabled = Boolean\(import\.meta\.env\.FT_NEWSLETTER_ENABLED\);/);
		assert.match(footer, /\{newsletterEnabled && <a href="\/newsletter">Newsletter signup<\/a>\}/);
		assert.equal(footer.split('href="/newsletter"').length, 2, 'no link outside the condition');
	});

	it('sends through the Amazon SES transport', () => {
		assert.match(read('../src/newsletter/plugin.ts'), /transports: \[sesTransport\(\)\]/);
	});

	it('resizes pictures with its own Images binding, leaving IMAGES unbound (#384)', () => {
		assert.match(read('../src/newsletter/plugin.ts'), /resizePicture: cloudflareImagesResizer\(images\)/);
		const wrangler = read('../wrangler.jsonc');
		assert.equal(wrangler.match(/"images": \{\s+"binding": "NEWSLETTER_IMAGES"\s+\}/g)?.length, 2, 'production and staging');
		assert.doesNotMatch(wrangler, /"binding": "IMAGES"/);
	});

	it('only the staging deploy build switches it on', () => {
		const deploy = read('../../scripts/Deploy-EnvironmentCommon.ps1');
		assert.match(deploy, /\$env:FT_NEWSLETTER = if \(\$script:DeployEnvironment -eq "staging"\) \{ "on" \} else \{ "off" \}/);
	});

	it('/newsletter checks the session before rendering anything', () => {
		const page = read('../src/newsletter/page.ts');
		const gate = page.indexOf('await requireReaderPageSession(');
		assert.ok(gate > 0);
		assert.ok(gate < page.indexOf('return confirmationPage('));
		assert.ok(gate < page.indexOf('return newsletterSignupFormResponse('));
	});

	it('hands confirmation, unsubscribe and result links to the plugin page', () => {
		assert.match(read('../src/newsletter/page.ts'), /\['token', 'result', 'unsubscribe'\]\.some\(/);
	});

	it('keeps an unsubscribe token through the login wall', async () => {
		const token = `u1.${'a'.repeat(43)}.weekly.${'b'.repeat(43)}`;
		const url = new URL(`https://staging.freedomtimes.news/newsletter?unsubscribe=${token}`);
		assert.equal(sanitizeReturnToPath(url.pathname + url.search), `/newsletter?unsubscribe=${token}`);
	});

	it('keeps the confirmation token through the login wall', async () => {
		const url = new URL('https://staging.freedomtimes.news/newsletter?token=abc123');
		const response = await requireReaderPageSession({
			cookies: { get: () => undefined, set: () => {}, delete: () => {} } as never,
			url,
			pathname: url.pathname,
			request: new Request(url),
			redirect: (location: string) => new Response(null, { status: 302, headers: { location } }),
		});
		assert.ok(response instanceof Response);
		const wall = new URL(response.headers.get('location')!, url);
		assert.equal(wall.searchParams.get('next'), '/newsletter?token=abc123');
		const html = await secureAccessWallResponse(false, wall.searchParams.get('next')).text();
		assert.ok(html.includes(`/auth/login?next=${encodeURIComponent('/newsletter?token=abc123')}`));
	});

	it('the form posts to the plugin with nothing ticked, and keeps the Origin header', async () => {
		const response = newsletterSignupFormResponse();
		assert.equal(response.headers.get('referrer-policy'), 'same-origin');
		const html = await response.text();
		assert.match(html, /action="\/_emdash\/api\/plugins\/emdash-newsletter\/signup-form"/);
		assert.doesNotMatch(html, /\schecked/);
	});
});
