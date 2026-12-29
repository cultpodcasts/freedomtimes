/** freedomtimes-alerts-intake: Google Alerts email in, D1, token-gated candidates out. */
import { handleRequest } from './api.ts';
import { handleEmail } from './email.ts';
import type { Env } from './env.ts';
import { prune } from './store.ts';

export default {
	async email(message, env) {
		await handleEmail(message, env);
	},
	async fetch(request, env) {
		return handleRequest(request, env);
	},
	async scheduled(_controller, env) {
		await prune(env.DB, new Date());
	},
} satisfies ExportedHandler<Env>;
