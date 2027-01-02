/** Worker bindings for the staff invite list and for deleting refused sign-ins (#373). */
import { env as cfEnv } from 'cloudflare:workers';

import { readOptionalEnv } from './auth';
import { removeRefusedSignIn, type ManagementCredential } from './refused-sign-in';
import { isEmailInvited, type InviteKv } from './staff-invites';

export function staffInviteKv(): InviteKv {
	const kv = (cfEnv as Record<string, unknown>).SESSION as InviteKv | undefined;
	if (!kv) throw new Error('KV binding SESSION is missing');
	return kv;
}

/**
 * Auth0 machine-to-machine app with `read:users`, `read:roles` and `delete:users`. Unset: nothing
 * is deleted. `AUTH0_MGMT_DOMAIN` is only needed when `AUTH0_DOMAIN` is a custom domain.
 */
function managementCredential(): ManagementCredential | null {
	const clientId = readOptionalEnv('AUTH0_MGMT_CLIENT_ID').trim();
	const clientSecret = readOptionalEnv('AUTH0_MGMT_CLIENT_SECRET').trim();
	const domain = (readOptionalEnv('AUTH0_MGMT_DOMAIN') || readOptionalEnv('AUTH0_DOMAIN')).trim();
	return clientId && clientSecret && domain ? { domain, clientId, clientSecret } : null;
}

/** Whether refused sign-ins are being deleted at all: the credential is set. */
export function isRefusedSignInDeletionOn(): boolean {
	return managementCredential() !== null;
}

export async function removeRefusedSignInRecord(subject: string | undefined, requestId: string): Promise<void> {
	const result = await removeRefusedSignIn({
		subject,
		credential: managementCredential(),
		isInvited: (email) => isEmailInvited(staffInviteKv(), email),
	});
	// A failed deletion (e.g. an expired secret) is not retried until that person signs in again.
	const log = result.outcome === 'kept-error' ? console.warn : console.info;
	log('[auth.callback] refused sign-in account record', { requestId, ...result });
}
