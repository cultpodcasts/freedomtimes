/**
 * The plugin definition behind `social-image-gate.ts`, without `cloudflare:` imports, so the test can
 * run it in a real EmDash runtime with its own bucket.
 *
 * `content:beforePublish` and `content:beforeSchedule` run for every publish and schedule, whoever
 * asks (admin, REST, MCP, the scheduler). They do not run when an entry is saved without publishing,
 * so a `seo`-only update of an already published entry is not checked (CONTENT_PROMOTION_RUNBOOK.md).
 */
import { definePlugin, type PluginContext, type ResolvedPlugin } from 'emdash';

import { MEDIA_FILE_PATH, checkSocialImages } from '../lib/social-image-size.mjs';

export const SOCIAL_IMAGE_GATE_PLUGIN_ID = 'ft-social-image-gate';
export const SOCIAL_IMAGE_GATE_CAPABILITIES = ['hooks.content-policy:register', 'media:read', 'media:bytes:read'] as const;

/** EmDash refuses a longer or multi-line cancel reason. */
const MAX_REASON = 500;

/** The part of the R2 `MEDIA` binding the gate needs. */
export type SocialImageBucket = {
	head(key: string): Promise<{ size: number; httpMetadata?: { contentType?: string } } | null>;
};

function readBytes(bucket: SocialImageBucket, ctx: PluginContext) {
	return async (value: string): Promise<number> => {
		// A bare media id: EmDash gives a plugin no storage key for it, so count the file's bytes.
		if (!value.startsWith(MEDIA_FILE_PATH)) {
			const media = await ctx.media!.readBytes!(value);
			if (!media.mimeType.startsWith('image/')) throw new Error(`media ${value} is ${media.mimeType}, not an image`);
			return media.size;
		}
		const key = decodeURIComponent(value.slice(MEDIA_FILE_PATH.length).split(/[?#]/)[0]);
		const object = await bucket.head(key);
		if (!object) throw new Error(`no file ${key}`);
		const type = object.httpMetadata?.contentType;
		if (type && !type.startsWith('image/')) throw new Error(`${key} is ${type}, not an image`);
		return object.size;
	};
}

export function createSocialImageGate(getBucket: () => SocialImageBucket): ResolvedPlugin {
	async function policy(event: { content: Record<string, unknown> }, ctx: PluginContext) {
		const { data, seo } = event.content as {
			data?: Record<string, unknown>;
			seo?: Record<string, unknown>;
		};
		try {
			await checkSocialImages({ data, seo }, readBytes(getBucket(), ctx));
		} catch (e) {
			const reason = (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ');
			return { cancel: true as const, reason: reason.slice(0, MAX_REASON) };
		}
		return undefined;
	}

	return definePlugin({
		id: SOCIAL_IMAGE_GATE_PLUGIN_ID,
		version: '1.0.0',
		capabilities: [...SOCIAL_IMAGE_GATE_CAPABILITIES],
		hooks: {
			'content:beforePublish': { handler: policy },
			'content:beforeSchedule': { handler: policy },
		},
	});
}
