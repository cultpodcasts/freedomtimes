/**
 * Header.astro wiring (#214): an anonymous reader gets a search-only masthead (no empty nav
 * landmark, no lone Home link, no hamburger on mobile), the search form lives outside the nav so it
 * stays visible, and the Capacitor script restores the nav when it reveals Sign in.
 * Source checks, like the other Astro-wiring tests: the logged-out layout cannot be seen on staging.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const header = readFileSync(fileURLToPath(new URL('../src/components/Header.astro', import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const markup = header.slice(header.indexOf('---', 3) + 3, header.indexOf('<style>'));
const css = header.slice(header.indexOf('<style>'), header.indexOf('</style>'));
const script = header.slice(header.indexOf('<script>'));

describe('Header search-only masthead', () => {
	it('flags the masthead search-only unless the reader is an admin or signed in', () => {
		assert.match(header, /const hasNavLinks = Boolean\(isAdmin \|\| isSignedIn\);/);
		assert.match(markup, /<header class=\{`masthead\$\{hasNavLinks \? '' : ' search-only'\}`\}>/);
	});

	it('renders the search form exactly once, outside the nav, with a single input id', () => {
		assert.equal(markup.match(/<form class="site-search"/g)?.length, 1);
		assert.equal(markup.match(/id="site-search-q"/g)?.length, 1);
		assert.equal(markup.match(/for="site-search-q"/g)?.length, 1);
		const nav = markup.slice(markup.indexOf('<nav class="main-nav">'), markup.indexOf('</nav>'));
		assert.ok(nav.length > 0);
		assert.ok(!nav.includes('site-search'), 'the search form must not be inside <nav>');
		assert.ok(markup.indexOf('<form class="site-search"') < markup.indexOf('<nav class="main-nav">'));
	});

	it('hides Home for an anonymous reader and Sign in until the client reveals it', () => {
		assert.match(markup, /class=\{`nav-home[^`]*`\}\s+hidden=\{!hasNavLinks\}/);
		assert.match(markup, /class="nav-sign-in"[\s\S]*?\bhidden\b\s*>/);
	});

	it('drops the empty nav landmark at every width, not only on mobile', () => {
		const rule = /\.search-only \.nav-links,\s*\.search-only \.breadcrumbs,\s*\.search-only nav\.main-nav \{\s*display: none;/;
		assert.match(css, rule);
		// The rule must sit outside any media query so it applies to desktop too.
		assert.ok(css.indexOf(css.match(rule)![0]) < css.indexOf('@media'));
	});

	it('hides the hamburger on mobile when search-only', () => {
		assert.match(css, /@media \(max-width: 768px\)[\s\S]*\.search-only \.mobile-nav-toggle \{\s*display: none;/);
	});

	it('keeps the edition line clear of the absolutely positioned desktop search box', () => {
		assert.match(css, /@media \(min-width: 769px\)[\s\S]*?\.site-search \{\s*position: absolute;/);
		assert.match(css, /@media \(min-width: 769px\)[\s\S]*?\.edition \{\s*padding-right: \d+(\.\d+)?rem;/);
	});

	it('the Capacitor script removes search-only and reveals Home and Sign in together', () => {
		assert.match(script, /Capacitor\.isNativePlatform\(\)/);
		assert.match(script, /signInLink\.hidden = false;/);
		assert.match(script, /homeLink\.hidden = false;/);
		assert.match(script, /querySelector\('\.masthead'\)\?\.classList\.remove\('search-only'\)/);
	});
});
