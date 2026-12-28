/** D1 reads and writes. Every value is bound; no SQL is built from input. */
import { CANDIDATE_RETENTION_DAYS, RAW_RETENTION_DAYS } from './limits.ts';
import type { AlertResult } from './parse-alert.ts';
import { urlKey } from './url.ts';

export type StoredMessage = {
	messageId: string;
	receivedAt: string;
	query: string;
	raw: string;
	results: AlertResult[];
};

/** Stores one email and its links in one transaction. Replaying the same message changes nothing. */
export async function storeMessage(db: D1Database, message: StoredMessage): Promise<boolean> {
	const seen = await db
		.prepare('SELECT 1 FROM alert_messages WHERE message_id = ?1')
		.bind(message.messageId)
		.first();
	if (seen) return false;

	const statements = [
		db
			.prepare(
				`INSERT INTO alert_messages (message_id, received_at, query, status, raw)
				 VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (message_id) DO NOTHING`,
			)
			.bind(
				message.messageId,
				message.receivedAt,
				message.query,
				message.results.length ? 'parsed' : 'unparsed',
				message.raw,
			),
	];
	for (const result of message.results) {
		const key = await urlKey(result.url);
		statements.push(
			db
				.prepare(
					`INSERT INTO alert_candidates (url_key, url, title, snippet, source_name, first_seen_at, last_seen_at)
					 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
					 ON CONFLICT (url_key) DO UPDATE SET
					   last_seen_at = excluded.last_seen_at,
					   snippet = CASE WHEN snippet = '' THEN excluded.snippet ELSE snippet END,
					   source_name = CASE WHEN source_name = '' THEN excluded.source_name ELSE source_name END`,
				)
				.bind(key, result.url.href, result.title, result.snippet, result.sourceName, message.receivedAt),
			db
				.prepare(
					`INSERT INTO alert_candidate_queries (url_key, query, message_id, seen_at)
					 VALUES (?1, ?2, ?3, ?4) ON CONFLICT (url_key, query, message_id) DO NOTHING`,
				)
				.bind(key, message.query, message.messageId, message.receivedAt),
		);
	}
	await db.batch(statements);
	return true;
}

export type Candidate = {
	url: string;
	url_key: string;
	title: string;
	snippet: string;
	source_name: string;
	queries: string[];
	message_ids: string[];
	first_seen_at: string;
	last_seen_at: string;
};

type CandidateRow = Omit<Candidate, 'queries' | 'message_ids'> & { queries: string; message_ids: string };

export type Window = { since: string; until: string; afterSeenAt: string; afterKey: string; limit: number };

/** Candidates first seen in [since, until), oldest first, after the cursor position. */
export async function listCandidates(db: D1Database, window: Window): Promise<Candidate[]> {
	const { results } = await db
		.prepare(
			`SELECT c.url, c.url_key, c.title, c.snippet, c.source_name, c.first_seen_at, c.last_seen_at,
			   (SELECT json_group_array(DISTINCT q.query) FROM alert_candidate_queries q WHERE q.url_key = c.url_key) AS queries,
			   (SELECT json_group_array(DISTINCT q.message_id) FROM alert_candidate_queries q WHERE q.url_key = c.url_key) AS message_ids
			 FROM alert_candidates c
			 WHERE c.first_seen_at >= ?1 AND c.first_seen_at < ?2
			   AND (c.first_seen_at > ?3 OR (c.first_seen_at = ?3 AND c.url_key > ?4))
			 ORDER BY c.first_seen_at, c.url_key
			 LIMIT ?5`,
		)
		.bind(window.since, window.until, window.afterSeenAt, window.afterKey, window.limit)
		.all<CandidateRow>();
	return results.map((row) => ({
		...row,
		queries: JSON.parse(row.queries) as string[],
		message_ids: JSON.parse(row.message_ids) as string[],
	}));
}

/** Emails in the window that gave no links: the sign that Google changed its layout. */
export async function countUnparsed(db: D1Database, since: string, until: string): Promise<number> {
	const row = await db
		.prepare(
			`SELECT COUNT(*) AS n FROM alert_messages
			 WHERE status = 'unparsed' AND received_at >= ?1 AND received_at < ?2`,
		)
		.bind(since, until)
		.first<{ n: number }>();
	return row?.n ?? 0;
}

export async function prune(db: D1Database, now: Date): Promise<void> {
	const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
	const rawCutoff = daysAgo(RAW_RETENTION_DAYS);
	const cutoff = daysAgo(CANDIDATE_RETENTION_DAYS);
	await db.batch([
		db.prepare('UPDATE alert_messages SET raw = NULL WHERE raw IS NOT NULL AND received_at < ?1').bind(rawCutoff),
		db.prepare('DELETE FROM alert_messages WHERE received_at < ?1').bind(cutoff),
		db.prepare('DELETE FROM alert_candidates WHERE last_seen_at < ?1').bind(cutoff),
		db.prepare(
			'DELETE FROM alert_candidate_queries WHERE url_key NOT IN (SELECT url_key FROM alert_candidates)',
		),
	]);
}
