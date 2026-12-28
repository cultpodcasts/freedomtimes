/**
 * Site-local EmDash plugin: refuse to publish or schedule an entry whose share images are
 * 1,000,000 bytes or more, or cannot be read (#258). Registered in astro.config.ts.
 */
import { env as cfEnv } from 'cloudflare:workers';
import type { ResolvedPlugin } from 'emdash';

import { createSocialImageGate, type SocialImageBucket } from './social-image-gate-policy';

export function createPlugin(): ResolvedPlugin {
	return createSocialImageGate(() => (cfEnv as unknown as { MEDIA: SocialImageBucket }).MEDIA);
}

export default createPlugin;
