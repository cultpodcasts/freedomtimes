/**
 * `/newsletter` (injected by astro.config.ts in staging builds only): the signup form, and the
 * plugin's own page when there is a `token` (confirm), `unsubscribe` or `result`.
 * Always needs a session while the path is not in PUBLIC_READER_PATHS.
 */
import { GET as confirmationPage } from '@cultpodcasts/emdash-newsletter/page';
import type { APIRoute } from 'astro';

import { requireReaderPageSession } from '../lib/editorial-session';
import { newsletterSignupFormResponse } from './signup-form';

export const prerender = false;

export const GET: APIRoute = async (context) => {
	const session = await requireReaderPageSession({
		cookies: context.cookies,
		url: context.url,
		request: context.request,
		redirect: context.redirect,
		pathname: context.url.pathname,
	});
	if (session instanceof Response) return session;

	const { searchParams } = context.url;
	// Confirmation links carry `token`, unsubscribe links `unsubscribe`, form redirects `result`.
	if (['token', 'result', 'unsubscribe'].some((name) => searchParams.has(name))) {
		// EmDash sets `locals.emdash` at runtime; the adapter's `Locals` type does not declare it.
		return confirmationPage({ url: context.url, locals: context.locals as Parameters<typeof confirmationPage>[0]['locals'] });
	}
	return newsletterSignupFormResponse();
};
