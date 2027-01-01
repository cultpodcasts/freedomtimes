/**
 * Test doubles. D1 is stood in for by node:sqlite running the real migration, so the SQL is
 * exercised. The alert HTML is modelled on Google Alerts' layout, not copied from a real email.
 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const MIGRATION = new URL('../../infra/alerts-database/migrations/0001_create_alert_intake.sql', import.meta.url);

export function testDb(): { db: D1Database; sqlite: DatabaseSync } {
	const sqlite = new DatabaseSync(':memory:');
	sqlite.exec(readFileSync(MIGRATION, 'utf8'));
	const statement = (sql: string, values: any[] = []): any => ({
		bind: (...bound: any[]) => statement(sql, bound),
		first: async () => sqlite.prepare(sql).get(...numbered(sql, values)) ?? null,
		all: async () => ({ results: sqlite.prepare(sql).all(...numbered(sql, values)) }),
		run: () => sqlite.prepare(sql).run(...numbered(sql, values)),
	});
	const db = {
		prepare: (sql: string) => statement(sql),
		batch: async (statements: any[]) => {
			sqlite.exec('BEGIN');
			try {
				for (const s of statements) s.run();
				sqlite.exec('COMMIT');
			} catch (error) {
				sqlite.exec('ROLLBACK');
				throw error;
			}
		},
	};
	return { db: db as unknown as D1Database, sqlite };
}

/** node:sqlite binds ?1-style parameters by name. */
function numbered(sql: string, values: any[]): any[] {
	if (!/\?\d/.test(sql)) return values;
	return [Object.fromEntries(values.map((value, i) => [`?${i + 1}`, value]))];
}

export function googleLink(target: string): string {
	return `https://www.google.com/url?rct=j&amp;sa=t&amp;url=${encodeURIComponent(target)}&amp;ct=ga&amp;cd=abc&amp;usg=xyz`;
}

export function article(target: string, title: string, source = 'Le Journal', snippet = 'Un extrait.'): string {
	return `<tr itemscope itemtype="http://schema.org/Article"><td>
		<a href="${googleLink(target)}" itemprop="url"><span itemprop="name">${title}</span></a>
		<div itemprop="publisher" itemscope itemtype="http://schema.org/Organization"><a><span itemprop="name">${source}</span></a></div>
		<div itemprop="description">${snippet}</div>
		<a href="https://www.google.com/alerts/share?hl=fr&amp;ref=x">share</a>
	</td></tr>`;
}

export function alertHtml(...articles: string[]): string {
	return `<html><body><table>${articles.join('')}</table>
		<a href="https://www.google.com/alerts?source=alertsmail">See more results</a>
		<a href="https://www.google.com/alerts/remove?x=1">Unsubscribe</a></body></html>`;
}

export const PASS = 'mx.cloudflare.net; spf=pass smtp.mailfrom=alerts.bounces.google.com; dkim=pass header.d=google.com; dmarc=pass header.from=google.com';

export type EmailSpec = {
	from?: string;
	subject?: string;
	auth?: string | null;
	extraHeaders?: string[];
	/** null leaves the header out. */
	messageId?: string | null;
	to?: string;
	html?: string;
};

export function rawEmail(spec: EmailSpec = {}): string {
	const {
		from = 'Google Alerts <googlealerts-noreply@google.com>',
		subject = 'Google Alert - secte OR sectes',
		auth = PASS,
		extraHeaders = [],
		messageId = '<m1@google.com>',
		to = 'alerts@freedomtimes.news',
		html = alertHtml(article('https://www.example.fr/a?utm_source=x', 'Une <b>secte</b> au tribunal')),
	} = spec;
	return [
		...(auth === null ? [] : [`Authentication-Results: ${auth}`]),
		...extraHeaders,
		`From: ${from}`,
		`To: ${to}`,
		`Subject: ${subject}`,
		...(messageId === null ? [] : [`Message-ID: ${messageId}`]),
		'MIME-Version: 1.0',
		'Content-Type: text/html; charset=UTF-8',
		'Content-Transfer-Encoding: 8bit',
		'',
		html,
	].join('\r\n');
}

export function fakeMessage(raw: string, rawSize = Buffer.byteLength(raw)) {
	const calls = { rejected: [] as string[], forwarded: [] as string[] };
	const message = {
		from: 'bounce@example.com',
		to: 'alerts@freedomtimes.news',
		headers: new Headers(),
		rawSize,
		raw: new Response(raw).body!,
		setReject: (reason: string) => calls.rejected.push(reason),
		forward: async (to: string) => calls.forwarded.push(to),
	};
	return { message: message as unknown as ForwardableEmailMessage, calls };
}
