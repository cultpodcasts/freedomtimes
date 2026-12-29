/**
 * Reads the HTML of one Google Alerts email.
 *
 * A result is any link wrapped in google.com/url. Its text is the title. Source name and snippet
 * come from the schema.org itemprop="publisher" / "description" elements of the enclosing
 * itemtype=".../Article" block when there is one, and are empty otherwise, so a change to Google's
 * layout loses detail before it loses links. NOT YET CHECKED AGAINST A REAL ALERT EMAIL.
 */
import { parseDocument } from 'htmlparser2';
import type { AnyNode, Element } from 'domhandler';
import { cleanText, MAX_QUERY, MAX_RESULTS_PER_EMAIL, MAX_SNIPPET, MAX_SOURCE, MAX_TITLE } from './limits.ts';
import { normaliseForKey, unwrapGoogleLink } from './url.ts';

export type AlertResult = { url: URL; title: string; snippet: string; sourceName: string };

const SUBJECT_PREFIX = /^\s*google alert\s*-\s*/i;

/** The alert's query, or null if this is not a single-alert results email. */
export function queryFromSubject(subject: string): string | null {
	if (!SUBJECT_PREFIX.test(subject)) return null;
	return cleanText(subject.replace(SUBJECT_PREFIX, ''), MAX_QUERY) || null;
}

function isElement(node: AnyNode): node is Element {
	return 'attribs' in node;
}

/** All elements under root in document order. Iterative: nesting depth is attacker-chosen. */
function elements(root: AnyNode): Element[] {
	const found: Element[] = [];
	const stack: AnyNode[] = [root];
	while (stack.length) {
		const node = stack.pop()!;
		if (isElement(node)) found.push(node);
		if ('children' in node) {
			for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
		}
	}
	return found;
}

function textOf(root: AnyNode): string {
	let out = '';
	const stack: AnyNode[] = [root];
	while (stack.length && out.length < 4000) {
		const node = stack.pop()!;
		if (node.type === 'text') out += node.data;
		else if (isElement(node) && node.name === 'br') out += ' ';
		else if (node.type !== 'script' && node.type !== 'style' && 'children' in node) {
			for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
		}
	}
	return out;
}

function enclosingArticle(node: Element): Element | null {
	for (let up = node.parent; up; up = up.parent) {
		if (isElement(up) && /\/Article$/i.test(up.attribs.itemtype ?? '')) return up;
	}
	return null;
}

function itemprop(root: Element, name: string): string {
	const match = elements(root).find((el) => el.attribs.itemprop === name);
	return match ? textOf(match) : '';
}

export function parseAlertHtml(html: string): AlertResult[] {
	const results = new Map<string, AlertResult>();
	for (const el of elements(parseDocument(html))) {
		if (results.size >= MAX_RESULTS_PER_EMAIL) break;
		if (el.name !== 'a' || !el.attribs.href) continue;
		const url = unwrapGoogleLink(el.attribs.href);
		if (!url) continue;
		// Image links have no text; the title link for the same story follows.
		const title = cleanText(textOf(el), MAX_TITLE);
		if (!title) continue;
		const key = normaliseForKey(url);
		if (results.has(key)) continue;
		const article = enclosingArticle(el);
		results.set(key, {
			url,
			title,
			snippet: article ? cleanText(itemprop(article, 'description'), MAX_SNIPPET) : '',
			sourceName: article ? cleanText(itemprop(article, 'publisher'), MAX_SOURCE) : '',
		});
	}
	return [...results.values()];
}
