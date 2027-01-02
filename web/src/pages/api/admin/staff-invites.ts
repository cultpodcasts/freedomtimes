/**
 * Staff invite list API (#373). Admin role only; POST also needs X-CSRF-Token.
 *   POST { action: 'add' | 'remove', email } → { ok: true }
 * Addresses are personal data: never log them.
 */
import type { APIRoute } from 'astro';

import { authorizeAdminApiRequest } from '../../../lib/admin-session';
import { hasAdminRole } from '../../../lib/auth';
import { addStaffInvite, normalizeInviteEmail, removeStaffInvite } from '../../../lib/staff-invites';
import { staffInviteKv } from '../../../lib/staff-invites-server';

export const prerender = false;

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store, private' },
	});
}

export const POST: APIRoute = async ({ cookies, request, url }) => {
	const session = await authorizeAdminApiRequest({
		cookies,
		request,
		url,
		roleCheck: hasAdminRole,
		logPrefix: 'admin-staff-invites',
		requireCsrf: true,
	});
	if (session instanceof Response) return session;

	let body: { action?: unknown; email?: unknown };
	try {
		body = (await request.json()) as typeof body;
	} catch {
		return json({ error: 'Request body must be JSON: { action, email }.' }, 400);
	}
	const email = normalizeInviteEmail(body?.email);
	if (!email) return json({ error: 'Enter one email address.' }, 400);
	if (body.action !== 'add' && body.action !== 'remove') return json({ error: "action must be 'add' or 'remove'." }, 400);

	try {
		if (body.action === 'add') {
			await addStaffInvite(staffInviteKv(), {
				email,
				addedAt: new Date().toISOString(),
				addedBy: session.displayName || session.requestId,
			});
		} else {
			await removeStaffInvite(staffInviteKv(), email);
		}
	} catch (error) {
		console.error('[admin-staff-invites] change failed', {
			action: body.action,
			error: error instanceof Error ? error.name : 'error',
		});
		return json({ error: 'Could not save the change.' }, 503);
	}
	return json({ ok: true });
};
