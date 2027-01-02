/**
 * Newsletter plugin entrypoint (staging builds only, see astro.config.ts and web/docs/STAGING_ACCESS.md).
 *
 * Email goes through Amazon SES, configured in the plugin's admin settings. Until that and
 * `EMDASH_ENCRYPTION_KEY` are set, signup answers "unavailable".
 */
import {
	cloudflareImagesResizer,
	createNewsletterPlugin,
	type ImagesBinding,
	type NewsletterOptions,
} from '@cultpodcasts/emdash-newsletter';
import { sesTransport } from '@cultpodcasts/emdash-newsletter-ses';
import { env } from 'cloudflare:workers';

// Cloudflare Images, for smaller copies of a round-up's pictures (#384). Deliberately not named
// IMAGES: that name would also switch on public /_image transforms (src/lib/image-endpoint-guard.ts).
const images = (env as Record<string, unknown>).NEWSLETTER_IMAGES as ImagesBinding | undefined;

export const createPlugin = (options: NewsletterOptions) =>
	createNewsletterPlugin(options, {
		transports: [sesTransport()],
		...(images ? { resizePicture: cloudflareImagesResizer(images) } : {}),
	});
