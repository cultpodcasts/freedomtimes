/**
 * Newsletter plugin entrypoint (staging builds only, see astro.config.ts and web/docs/STAGING_ACCESS.md).
 *
 * No email transport yet: signup answers "unavailable" until one is added to `transports`.
 */
import { createNewsletterPlugin, type NewsletterOptions } from '@cultpodcasts/emdash-newsletter';

export const createPlugin = (options: NewsletterOptions) =>
	createNewsletterPlugin(options, { transports: [] });
