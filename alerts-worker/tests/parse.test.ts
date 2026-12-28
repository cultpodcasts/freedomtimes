import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAlertHtml, queryFromSubject } from '../src/parse-alert.ts';
import { normaliseForKey, parsePublicUrl, unwrapGoogleLink } from '../src/url.ts';
import { alertHtml, article, googleLink } from './helpers.ts';

test('reads title, source, snippet and the unwrapped link; skips footer and share links', () => {
	const results = parseAlertHtml(
		alertHtml(
			article('https://www.example.fr/a?utm_medium=x&id=7#top', 'La <b>secte</b> &amp; le juge', 'Ouest', 'Un <b>procès</b>.'),
			article('https://example.de/sekte', 'Sekte vor Gericht', '', ''),
		),
	);
	assert.deepEqual(
		results.map((r) => ({ ...r, url: r.url.href })),
		[
			{ url: 'https://www.example.fr/a?id=7', title: 'La secte & le juge', sourceName: 'Ouest', snippet: 'Un procès.' },
			{ url: 'https://example.de/sekte', title: 'Sekte vor Gericht', sourceName: '', snippet: '' },
		],
	);
});

test('the same story twice in one email is one result, and text-less image links are skipped', () => {
	const results = parseAlertHtml(
		`<a href="${googleLink('https://example.com/x')}"><img src="i.png"></a>
		 <a href="${googleLink('https://example.com/x')}">Title</a>
		 <a href="${googleLink('http://www.example.com/x/?utm_source=a')}">Again</a>`,
	);
	assert.deepEqual(results.map((r) => r.title), ['Title']);
});

test('broken, empty and very deeply nested HTML do not throw', () => {
	assert.deepEqual(parseAlertHtml('<table><tr><td><a href="'), []);
	assert.deepEqual(parseAlertHtml(''), []);
	assert.equal(parseAlertHtml('<div>'.repeat(50_000) + `<a href="${googleLink('https://example.com/d')}">d</a>`).length, 1);
});

test('results and field lengths are capped, control characters removed', () => {
	const many = Array.from({ length: 80 }, (_, i) => article(`https://example.com/${i}`, `t${i}`));
	assert.equal(parseAlertHtml(alertHtml(...many)).length, 60);
	const [long] = parseAlertHtml(alertHtml(article('https://example.com/l', `a\u202eb\u0007c ${'x'.repeat(1000)}`)));
	assert.ok(long.title.startsWith('ab c xxx'));
	assert.equal(Array.from(long.title).length, 300);
});

test('only public http(s) targets behind a google.com/url wrapper are accepted', () => {
	const wrap = (target: string) => unwrapGoogleLink(`https://www.google.com/url?url=${encodeURIComponent(target)}`);
	assert.equal(wrap('https://news.example.org/a')?.href, 'https://news.example.org/a');
	for (const bad of [
		'javascript:alert(1)',
		'data:text/html,x',
		'file:///etc/passwd',
		'http://localhost/a',
		'http://127.0.0.1/a',
		'http://2130706433/a',
		'http://169.254.169.254/latest',
		'http://[::1]/a',
		'http://intranet/a',
		'http://printer.local/a',
		'https://user:pw@example.com/a',
		'https://example.com:8443/a',
		'https://www.google.com/alerts/remove?x=1',
		`https://example.com/${'a'.repeat(3000)}`,
	]) {
		assert.equal(wrap(bad), null, bad);
	}
	assert.equal(unwrapGoogleLink('https://google.com.evil.example/url?url=https://example.com/'), null);
	assert.equal(unwrapGoogleLink('https://example.com/url?url=https://example.org/'), null);
	assert.equal(unwrapGoogleLink('/url?url=https://example.org/'), null);
});

test('removing tracking parameters leaves the rest of the query byte for byte', () => {
	const target = 'https://example.com/a?q=a%20b&flag&utm_source=x&path=%2Fc+d&fbclid=z';
	const link = `https://www.google.com/url?url=${encodeURIComponent(target)}`;
	assert.equal(unwrapGoogleLink(link)?.href, 'https://example.com/a?q=a%20b&flag&path=%2Fc+d');
	const only = `https://www.google.com/url?url=${encodeURIComponent('https://example.com/a?utm_medium=x')}`;
	assert.equal(unwrapGoogleLink(only)?.href, 'https://example.com/a');
});

test('key form ignores scheme, www, m, tracking, parameter order and trailing slash', () => {
	const key = (s: string) => normaliseForKey(parsePublicUrl(s)!);
	assert.equal(key('http://M.Example.com/a/?b=2&a=1&fbclid=z#f'), key('https://www.example.com/a?a=1&b=2'));
	assert.notEqual(key('https://example.com/a?id=1'), key('https://example.com/a?id=2'));
	assert.notEqual(key('https://example.com/A'), key('https://example.com/a'));
});

test('query comes from a single-alert subject only', () => {
	assert.equal(queryFromSubject('Google Alert - "Jesus Army"'), '"Jesus Army"');
	assert.equal(queryFromSubject('Google Alerts - Please confirm'), null);
	assert.equal(queryFromSubject('Verify your email'), null);
});
