/** Every bound applied to outside input, in one place. */
export const MAX_EMAIL_BYTES = 1024 * 1024;
export const MAX_URL_LENGTH = 2048;
export const MAX_TITLE = 300;
export const MAX_SNIPPET = 600;
export const MAX_SOURCE = 120;
export const MAX_QUERY = 500;
export const MAX_MESSAGE_ID = 500;
export const MAX_RESULTS_PER_EMAIL = 60;

export const RAW_RETENTION_DAYS = 7;
export const CANDIDATE_RETENTION_DAYS = 120;

/** Collapse whitespace, drop control and bidi-override characters, truncate by code point. */
export function cleanText(value: string, max: number): string {
	const flat = value
		.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
		.replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
		.replace(/\s+/g, ' ')
		.trim();
	return Array.from(flat).slice(0, max).join('');
}
