/** The read API: one route, bearer token, closed unless a long enough token is configured. */
import type { Env } from './env.ts';
import { countUnparsed, listCandidates } from './store.ts';

const MIN_TOKEN_LENGTH = 32;
const DEFAULT_LIMIT = 500;
const MAX_LIMIT = 1000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2}))?$/;

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
	return Response.json(body, {
		status,
		headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers },
	});
}

/** Compares digests, so the time taken does not depend on how much of the token matched. */
async function tokenMatches(given: string, expected: string): Promise<boolean> {
	const digest = async (s: string) =>
		new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
	const [a, b] = await Promise.all([digest(given), digest(expected)]);
	let difference = 0;
	for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
	return difference === 0;
}

/** new Date() rolls 2026-02-30 into March; such a day must be refused, not moved. */
function isCalendarDay(day: string): boolean {
	const date = new Date(`${day}T00:00:00Z`);
	return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(day);
}

function instant(value: string | null, fallback: string): string | null {
	if (value === null) return fallback;
	// '+' in a query string arrives as a space.
	const text = value.replace(' ', '+');
	if (!ISO_DATE.test(text) || !isCalendarDay(text.slice(0, 10))) return null;
	const date = new Date(text);
	return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export async function handleRequest(request: Request, env: Env): Promise<Response> {
	const token = env.ALERTS_READ_TOKEN ?? '';
	const given = /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
	if (token.length < MIN_TOKEN_LENGTH || !(await tokenMatches(given, token))) {
		return json(401, { error: 'unauthorised' }, { 'www-authenticate': 'Bearer' });
	}

	const url = new URL(request.url);
	if (url.pathname !== '/v1/candidates') return json(404, { error: 'not_found' });
	if (request.method !== 'GET') return json(405, { error: 'method_not_allowed' }, { allow: 'GET' });

	const params = url.searchParams;
	const since = instant(params.get('since'), '1970-01-01T00:00:00.000Z');
	const until = instant(params.get('until'), '9999-12-31T00:00:00.000Z');
	if (!since || !until) return json(400, { error: 'since and until must be ISO 8601 dates' });

	const limit = Number(params.get('limit') ?? DEFAULT_LIMIT);
	if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
		return json(400, { error: `limit must be 1 to ${MAX_LIMIT}` });
	}

	const cursor = params.get('cursor');
	const position = cursor === null ? null : /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)_([0-9a-f]{64})$/.exec(cursor);
	if (cursor !== null && !position) return json(400, { error: 'bad cursor' });

	const candidates = await listCandidates(env.DB, {
		since,
		until,
		afterSeenAt: position?.[1] ?? '',
		afterKey: position?.[2] ?? '',
		limit,
	});
	const last = candidates.at(-1);
	return json(200, {
		candidates,
		next_cursor: candidates.length === limit && last ? `${last.first_seen_at}_${last.url_key}` : null,
		unparsed_messages: await countUnparsed(env.DB, since, until),
	});
}
