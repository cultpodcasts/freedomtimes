export type Env = {
	DB: D1Database;
	/** Secret. Bearer token for the read API. */
	ALERTS_READ_TOKEN?: string;
	/** Secret. A verified Email Routing destination for Google mail that is not an alert. */
	ALERTS_FORWARD_TO?: string;
};
