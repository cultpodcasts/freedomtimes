-- Google Alerts intake (D1 database freedomtimes-alerts-intake, Worker alerts-worker/).
-- Applied by hand with wrangler: docs/GOOGLE_ALERTS_INTAKE.md. All text from email is untrusted.

-- One row per accepted alert email. Idempotency is on message_id.
CREATE TABLE alert_messages (
	message_id  TEXT PRIMARY KEY,
	received_at TEXT NOT NULL,
	query       TEXT NOT NULL,
	status      TEXT NOT NULL CHECK (status IN ('parsed', 'unparsed')),
	-- Raw MIME, kept 7 days so the parser can be checked and fixed against real mail.
	raw         TEXT
);
CREATE INDEX alert_messages_received_at ON alert_messages (received_at);

-- One row per story, however many alerts find it.
CREATE TABLE alert_candidates (
	url_key       TEXT PRIMARY KEY,
	url           TEXT NOT NULL,
	title         TEXT NOT NULL,
	snippet       TEXT NOT NULL,
	source_name   TEXT NOT NULL,
	first_seen_at TEXT NOT NULL,
	last_seen_at  TEXT NOT NULL
);
CREATE INDEX alert_candidates_first_seen ON alert_candidates (first_seen_at, url_key);

-- Which alert (query) found which story, and in which email.
CREATE TABLE alert_candidate_queries (
	url_key    TEXT NOT NULL,
	query      TEXT NOT NULL,
	message_id TEXT NOT NULL,
	seen_at    TEXT NOT NULL,
	PRIMARY KEY (url_key, query, message_id)
);
