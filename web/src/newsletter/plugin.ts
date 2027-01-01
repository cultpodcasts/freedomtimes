/**
 * Newsletter plugin entrypoint (staging builds only, see astro.config.ts and web/docs/STAGING_ACCESS.md).
 *
 * Email goes through Amazon SES, configured in the plugin's admin settings. Until that and
 * `EMDASH_ENCRYPTION_KEY` are set, signup answers "unavailable".
 */
import { createNewsletterPlugin, type NewsletterOptions } from '@cultpodcasts/emdash-newsletter';
import { sesTransport } from '@cultpodcasts/emdash-newsletter-ses';

export const createPlugin = (options: NewsletterOptions) =>
	createNewsletterPlugin(options, { transports: [sesTransport()] });
