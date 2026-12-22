/**
 * Author pages (#221, Google News readiness).
 *
 * Freedom Times publishes under one byline, "He Who Shan't Be Named", a pseudonym used for
 * survivor safety. The byline is a code-backed page at `/authors/he-who-shant-be-named`:
 * the visible post byline links to it and post `NewsArticle` JSON-LD carries it as `author.url`.
 *
 * Pure functions and constants only (no Astro / emdash imports) so they can be unit tested.
 */

export const AUTHOR_SLUG = 'he-who-shant-be-named';
export const AUTHOR_NAME = "He Who Shan't Be Named";
export const AUTHOR_PATH = `/authors/${AUTHOR_SLUG}`;

/** Apostrophes folded so a curly quote in the stored byline still matches. */
function foldByline(name: string): string {
	return name
		.trim()
		.replace(/[\u2018\u2019\u02bc\u0060\u00b4]/g, "'")
		.replace(/\s+/g, ' ')
		.toLowerCase();
}

/** True when a byline is the site's single author byline. */
export function isSiteAuthorByline(name: string | null | undefined): boolean {
	if (typeof name !== 'string') return false;
	return foldByline(name) === foldByline(AUTHOR_NAME);
}

/** Author page path for a byline, or null when the byline has no author page. */
export function authorPathForByline(name: string | null | undefined): string | null {
	return isSiteAuthorByline(name) ? AUTHOR_PATH : null;
}

export interface AuthorPost {
	slug: string;
	title: string;
	publishedAt: string | null;
}

/**
 * ProfilePage + Person JSON-LD for the author page. The description says plainly that the
 * name is a pseudonym; it never identifies the people behind it.
 */
export function buildAuthorProfileJsonLd(input: {
	origin: string;
	description: string;
	posts: readonly AuthorPost[];
	publisherName: string;
}): Record<string, unknown> {
	const url = new URL(AUTHOR_PATH, input.origin).toString();
	const personId = `${url}#person`;
	return {
		'@context': 'https://schema.org',
		'@type': 'ProfilePage',
		url,
		name: `${AUTHOR_NAME} | ${input.publisherName}`,
		mainEntity: {
			'@type': 'Person',
			'@id': personId,
			name: AUTHOR_NAME,
			url,
			description: input.description,
			worksFor: {
				'@type': 'NewsMediaOrganization',
				name: input.publisherName,
				url: new URL('/', input.origin).toString(),
			},
		},
		hasPart: input.posts.map((post) => ({
			'@type': 'NewsArticle',
			headline: post.title,
			url: new URL(`/posts/${post.slug}`, input.origin).toString(),
			...(post.publishedAt ? { datePublished: post.publishedAt } : {}),
			author: { '@id': personId },
		})),
	};
}
