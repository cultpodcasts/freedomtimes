/**
 * Staff invite list (#373): email addresses allowed to keep an account before a role is given to
 * them. Personal data: it lives only in the Worker's KV `SESSION` namespace, one key per address
 * (so two edits cannot overwrite each other), never in this repository or Terraform.
 * Edited at `/admin/staff-invites`.
 */
export const STAFF_INVITE_KEY_PREFIX = 'staff-invite:';

export type StaffInvite = { email: string; addedAt: string; addedBy: string };

export type InviteKv = {
	get(key: string): Promise<string | null>;
	put(key: string, value: string): Promise<void>;
	delete(key: string): Promise<void>;
	list(options: { prefix: string; cursor?: string }): Promise<{
		keys: { name: string }[];
		list_complete: boolean;
		cursor?: string;
	}>;
};

/** Trimmed, lower-case address, or null when it is not one. */
export function normalizeInviteEmail(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const email = value.trim().toLowerCase();
	return email.length <= 254 && /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email) ? email : null;
}

const keyFor = (email: string) => `${STAFF_INVITE_KEY_PREFIX}${email}`;

/** Throws when KV fails, so a caller never reads "could not check" as "not invited". */
export async function isEmailInvited(kv: InviteKv, email: string): Promise<boolean> {
	const normalized = normalizeInviteEmail(email);
	return normalized !== null && (await kv.get(keyFor(normalized))) !== null;
}

export async function addStaffInvite(kv: InviteKv, invite: StaffInvite): Promise<void> {
	const { email, addedAt, addedBy } = invite;
	await kv.put(keyFor(email), JSON.stringify({ addedAt, addedBy }));
}

export async function removeStaffInvite(kv: InviteKv, email: string): Promise<void> {
	await kv.delete(keyFor(email));
}

export async function listStaffInvites(kv: InviteKv): Promise<StaffInvite[]> {
	const names: string[] = [];
	let cursor: string | undefined;
	do {
		const page = await kv.list({ prefix: STAFF_INVITE_KEY_PREFIX, cursor });
		names.push(...page.keys.map((key) => key.name));
		cursor = page.list_complete ? undefined : page.cursor;
	} while (cursor);

	const invites = await Promise.all(
		names.map(async (name) => {
			const raw = await kv.get(name);
			if (raw === null) return null;
			let meta: Partial<StaffInvite> = {};
			try {
				meta = JSON.parse(raw) as Partial<StaffInvite>;
			} catch {
				// A hand-written key still counts as an invitation.
			}
			return {
				email: name.slice(STAFF_INVITE_KEY_PREFIX.length),
				addedAt: meta.addedAt ?? '',
				addedBy: meta.addedBy ?? '',
			};
		}),
	);
	return invites.filter((invite) => invite !== null).sort((a, b) => a.email.localeCompare(b.email));
}
