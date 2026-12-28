/** The newsletter is built into staging only, and /newsletter needs a session (#256). */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { newsletterSignupFormResponse } from '../src/newsletter/signup-form.ts';

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

describe('newsletter wiring', () => {
	it('registers the plugin and the page only when the build sets FT_NEWSLETTER=on', () => {
		const config = read('../astro.config.ts');
		assert.match(config, /FT_NEWSLETTER \?\? ''\)\.trim\(\)\.toLowerCase\(\) === 'on'/);
		assert.match(config, /\.\.\.\(newsletterEnabled\s+\? \[newsletter\(/);
		assert.match(config, /\.\.\.\(newsletterEnabled\s+\? \[\s+\{\s+name: 'freedomtimes-newsletter-page'/);
	});

	it('sends through the Amazon SES transport', () => {
		assert.match(read('../src/newsletter/plugin.ts'), /transports: \[sesTransport\(\)\]/);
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

	it('the form posts to the plugin with nothing ticked, and keeps the Origin header', async () => {
		const response = newsletterSignupFormResponse();
		assert.equal(response.headers.get('referrer-policy'), 'same-origin');
		const html = await response.text();
		assert.match(html, /action="\/_emdash\/api\/plugins\/emdash-newsletter\/signup-form"/);
		assert.doesNotMatch(html, /\schecked/);
	});
});
