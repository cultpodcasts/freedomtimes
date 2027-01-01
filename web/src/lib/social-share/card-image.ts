/**
 * The card image of a post, as the Worker finds and reads it. Shared by the
 * admin panels and the publish hook so both send the same image (#285).
 */
import { env as cfEnv } from 'cloudflare:workers';

import { readArticleNotificationImagePath } from '../content/contentEntry';
import { createRenderLookupBudget } from '../content/renderLookup';
import { readBlueskyCardImageFromMedia, type BlueskyCardImageBucket, type ReadBlueskyCardImageBytes } from './bluesky';
import { absoluteCardImageUrl } from './policy';

/** Same OG pipeline as article pages (bare media ids, `_emdash_seo`, social → hero). */
export async function readShareCardImageUrl(
	item: { id: string; slug?: string | null; data?: unknown; seo?: unknown },
	siteOrigin: string,
): Promise<string | null> {
	const data: Record<string, unknown> = {
		...((item.data && typeof item.data === 'object' ? item.data : {}) as Record<string, unknown>),
	};
	if (item.slug && typeof data.slug !== 'string') data.slug = item.slug;
	const imagePath = await readArticleNotificationImagePath(
		{ id: item.id, data, seo: item.seo } as { id: string; data: Record<string, unknown> },
		// #195: one budget per post; a Turso timeout skips the rest (hero fallback).
		{ budget: createRenderLookupBudget() },
	);
	return imagePath ? absoluteCardImageUrl(imagePath, siteOrigin) : null;
}

/**
 * Bluesky link-card thumb: read MEDIA (R2) by storage key. Never HTTP-fetch
 * same-origin /_emdash/api/media/file/… — Worker→self hangs.
 */
export const readShareCardImageBytes: ReadBlueskyCardImageBytes = (storageKey) =>
	readBlueskyCardImageFromMedia((cfEnv as { MEDIA?: BlueskyCardImageBucket }).MEDIA, storageKey);
