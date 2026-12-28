/**
 * `/newsletter` (injected by astro.config.ts in staging builds only): the signup form, and the
 * plugin's own confirmation and result page when there is a `token` or `result`.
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
	if (searchParams.has('token') || searchParams.has('result')) {
		return confirmationPage(context);
	}
	return newsletterSignupFormResponse();
};
