/**
 * Homepage chip-to-dek spacing (#252).
 *
 * Before #199 the homepage `.subject-list` used `margin: 0 0 0.8rem`. Extracting
 * SubjectList dropped that bottom margin, and `.front-grid p` zeros `.story-dek`
 * margin-top, so the abstract sat flush against the chips. These source checks
 * keep a real gap on lead, secondary, and rail cards, and keep cards with no
 * subjects or no dek from picking up extra empty space.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const homepageView = readFileSync(
	fileURLToPath(new URL('../src/components/HomepageView.astro', import.meta.url)),
	'utf8',
).replace(/\r\n/g, '\n');
const subjectList = readFileSync(
	fileURLToPath(new URL('../src/components/content/SubjectList.astro', import.meta.url)),
	'utf8',
).replace(/\r\n/g, '\n');
const entryHeader = readFileSync(
	fileURLToPath(new URL('../src/components/content/EntryHeader.astro', import.meta.url)),
	'utf8',
).replace(/\r\n/g, '\n');

const ORIGINAL_CHIP_TO_DEK_GAP_REM = 0.8;

function cssBlock(source: string, selector: string): string {
	const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const match = source.match(new RegExp(`${escaped}\\s*\\{([^}]+)\\}`));
	assert.ok(match, `missing CSS rule ${selector}`);
	return match[1];
}

function remValue(token: string): number {
	const trimmed = token.trim();
	if (trimmed === '0') return 0;
	const match = trimmed.match(/^(-?[\d.]+)rem$/);
	assert.ok(match, `expected a rem length, got ${token}`);
	return Number(match[1]);
}

/** Expand a CSS margin shorthand into top/right/bottom/left rem values. */
function marginBox(block: string): { top: number; right: number; bottom: number; left: number } {
	const shorthand = block.match(/(?:^|\n)\s*margin:\s*([^;]+);/);
	const bottomDecl = block.match(/(?:^|\n)\s*margin-bottom:\s*([^;]+);/);
	const topDecl = block.match(/(?:^|\n)\s*margin-top:\s*([^;]+);/);

	let top = 0;
	let right = 0;
	let bottom = 0;
	let left = 0;

	if (shorthand) {
		const parts = shorthand[1].trim().split(/\s+/);
		if (parts.length === 1) {
			top = right = bottom = left = remValue(parts[0]);
		} else if (parts.length === 2) {
			top = bottom = remValue(parts[0]);
			right = left = remValue(parts[1]);
		} else if (parts.length === 3) {
			top = remValue(parts[0]);
			right = left = remValue(parts[1]);
			bottom = remValue(parts[2]);
		} else if (parts.length === 4) {
			top = remValue(parts[0]);
			right = remValue(parts[1]);
			bottom = remValue(parts[2]);
			left = remValue(parts[3]);
		} else {
			assert.fail(`unrecognised margin shorthand: ${shorthand[1]}`);
		}
	}

	if (topDecl) top = remValue(topDecl[1]);
	if (bottomDecl) bottom = remValue(bottomDecl[1]);
	return { top, right, bottom, left };
}

describe('homepage subject chip to abstract spacing (#252)', () => {
	it('keeps SubjectList immediately above .story-dek on lead, secondary, and rail cards', () => {
		const pairs = homepageView.match(
			/<SubjectList subjects=\{[^}]+\} \/>\s*\{[^}]*\.dek && <p class="story-dek">/g,
		);
		assert.equal(pairs?.length, 3, 'lead, secondary, and rail must each render chips then dek');
	});

	it('omits the chip list when a story has no subjects, so headline-to-dek spacing stays on the heading', () => {
		assert.match(subjectList, /\{chips\.length > 0 && \(/);
		assert.match(homepageView, /\.lead h2 \{[\s\S]*?margin:\s*0 0 1rem;/);
		assert.match(homepageView, /\.secondary h3 \{[\s\S]*?margin:\s*0 0 0\.8rem;/);
		assert.match(homepageView, /\.rail h4 \{[\s\S]*?margin:\s*0 0 0\.6rem;/);
	});

	it('zeros homepage paragraph margin-top, so the chip row must supply the dek gap', () => {
		const paragraph = cssBlock(homepageView, '.front-grid p');
		assert.match(paragraph, /margin:\s*0 0 1rem;/);
		const dek = cssBlock(homepageView, '.story-dek');
		assert.doesNotMatch(dek, /margin-top\s*:/);
		assert.doesNotMatch(dek, /(?:^|\n)\s*margin\s*:/);
	});

	it('restores at least the original 0.8rem bottom margin on SubjectList', () => {
		const list = cssBlock(subjectList, '.subject-list');
		const margin = marginBox(list);
		assert.ok(
			margin.bottom >= ORIGINAL_CHIP_TO_DEK_GAP_REM,
			`SubjectList bottom margin is ${margin.bottom}rem; need >= ${ORIGINAL_CHIP_TO_DEK_GAP_REM}rem so chips do not sit on the abstract`,
		);
		assert.ok(margin.top > 0, 'SubjectList still needs a top margin under the headline');
	});

	it('does not let HomepageView collapse SubjectList margins after the extract', () => {
		assert.doesNotMatch(homepageView, /\.subject-list\s*\{/);
		assert.doesNotMatch(homepageView, /:global\(\.subject-list\)/);
	});

	it('article headers still place SubjectList at the end of the header, not above a dek', () => {
		assert.match(entryHeader, /<SubjectList subjects=\{subjects\} \/>\s*<\/header>/);
		assert.doesNotMatch(entryHeader, /story-dek/);
	});
});
