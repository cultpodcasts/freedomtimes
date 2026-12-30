/**
 * Generic feature switches (PR #198). Pure: registry, parsing, precedence and audit trail.
 * I/O lives in feature-switches-server.ts (KV `SESSION`, never Turso). See web/docs/FEATURE_SWITCHES.md.
 *
 * Effective state, first match wins:
 *   1. admin override (KV, set at /admin/feature-switches)       → source `override`
 *   2. Worker var (`envVar` in wrangler.jsonc, e.g. NOTIFICATIONS_ENABLED=on|off) → source `config`
 *   3. the switch's `defaultEnabled`                              → source `default`
 * and then, if that says "on" but a dependency is down, `auto-off` (e.g. subscriptions DB unavailable).
 * An override can turn a switch off, or back on, but never past an auto-off.
 */

export type FeatureSwitchDefinition = {
	name: string;
	label: string;
	description: string;
	/** Worker var holding the deploy-time default (`on` / `off`). */
	envVar: string;
	/** Used when neither an override nor the Worker var is set. */
	defaultEnabled: boolean;
	/**
	 * Testing switch: only an admin override turns it on, for this long. The Worker var and
	 * `defaultEnabled` are ignored, so it is off unless an unexpired override says otherwise.
	 */
	expiresAfterMs?: number;
	/** Listed and changeable only on a locked site (staging); absent on the public site. */
	lockedSiteOnly?: boolean;
};

/** Lets Amazon SNS post bounce and complaint reports to locked staging (#295, web/docs/STAGING_ACCESS.md). */
export const SES_REPORTS_SWITCH = 'staging-ses-reports';
export const SES_REPORTS_SWITCH_MS = 24 * 60 * 60 * 1000;

export const FEATURE_SWITCHES = [
	{
		name: 'notifications',
		label: 'Reader notifications',
		description:
			'Push notification sign-up (web and app), the "Get notified" callout, device registration and test pushes. Needs the subscriptions database (Turso).',
		envVar: 'NOTIFICATIONS_ENABLED',
		defaultEnabled: true,
	},
	{
		name: SES_REPORTS_SWITCH,
		label: 'Testing: Amazon SES bounce and complaint reports',
		description:
			'Lets anyone on the internet POST to one route, the newsletter email-events route for Amazon SES, so that Amazon SNS can deliver reports. The route still checks the SNS signature and topic ARN. Turns itself off 24 hours after Enable.',
		envVar: 'STAGING_SES_REPORTS',
		defaultEnabled: false,
		expiresAfterMs: SES_REPORTS_SWITCH_MS,
		lockedSiteOnly: true,
	},
] as const satisfies readonly FeatureSwitchDefinition[];

export type FeatureSwitchName = (typeof FEATURE_SWITCHES)[number]['name'];

export function getFeatureSwitchDefinition(name: string): FeatureSwitchDefinition | undefined {
	return FEATURE_SWITCHES.find((s) => s.name === name);
}

export function isFeatureSwitchAvailable(definition: FeatureSwitchDefinition, lockedSite: boolean): boolean {
	return lockedSite || !definition.lockedSiteOnly;
}

/** `on`/`true`/`1`/`yes` → true, `off`/`false`/`0`/`no` → false, anything else → undefined (unset). */
export function parseSwitchValue(raw: string | undefined | null): boolean | undefined {
	const v = (raw ?? '').trim().toLowerCase();
	if (['on', 'true', '1', 'yes', 'enabled'].includes(v)) return true;
	if (['off', 'false', '0', 'no', 'disabled'].includes(v)) return false;
	return undefined;
}

export type FeatureSwitchOverride = { enabled: boolean; by: string; at: string; expiresAt?: string };

export function parseOverride(raw: string | null | undefined): FeatureSwitchOverride | null {
	if (!raw) return null;
	try {
		const o = JSON.parse(raw) as Partial<FeatureSwitchOverride>;
		if (typeof o.enabled !== 'boolean') return null;
		return {
			enabled: o.enabled,
			by: String(o.by ?? 'unknown'),
			at: String(o.at ?? ''),
			...(typeof o.expiresAt === 'string' ? { expiresAt: o.expiresAt } : {}),
		};
	} catch {
		return null;
	}
}

export type FeatureSwitchSource = 'override' | 'config' | 'default' | 'auto-off';

export type FeatureSwitchState = {
	name: string;
	label: string;
	enabled: boolean;
	source: FeatureSwitchSource;
	/** Human-readable explanation of `enabled`, shown on /admin/feature-switches. */
	reason: string;
	envVar: string;
	/** Parsed Worker var (undefined = unset or unrecognised). */
	configured: boolean | undefined;
	override: FeatureSwitchOverride | null;
	autoOffReason: string | null;
};

const onOff = (b: boolean) => (b ? 'on' : 'off');

/** The switch's state before dependencies are considered (override → config → default). */
export function resolveBaseSwitch(
	definition: FeatureSwitchDefinition,
	envRaw: string | undefined,
	override: FeatureSwitchOverride | null,
	now: number = Date.now(),
): Omit<FeatureSwitchState, 'autoOffReason'> {
	const configured = parseSwitchValue(envRaw);
	const common = { name: definition.name, label: definition.label, envVar: definition.envVar, configured, override };
	if (definition.expiresAfterMs !== undefined) {
		const left = Date.parse(override?.expiresAt ?? '') - now;
		// A missing or unreadable expiry, or one further away than the switch allows, counts as off.
		const open = override?.enabled === true && left > 0 && left <= definition.expiresAfterMs;
		if (open) {
			return { ...common, enabled: true, source: 'override', reason: `Turned on by ${override.by}; closes ${override.expiresAt}` };
		}
		const reason = override?.enabled ? 'Off: the time it was turned on for has passed' : 'Off until an admin turns it on';
		return { ...common, enabled: false, source: override ? 'override' : 'default', reason };
	}
	if (override) {
		return { ...common, enabled: override.enabled, source: 'override', reason: `Admin override: ${onOff(override.enabled)} (by ${override.by}, ${override.at})` };
	}
	if (configured !== undefined) {
		return { ...common, enabled: configured, source: 'config', reason: `${definition.envVar}=${onOff(configured)} (wrangler.jsonc)` };
	}
	return { ...common, enabled: definition.defaultEnabled, source: 'default', reason: `Default: ${onOff(definition.defaultEnabled)} (${definition.envVar} unset)` };
}

/** Apply a dependency check. `autoOffReason` non-null forces the switch off. */
export function applyAutoOff(base: Omit<FeatureSwitchState, 'autoOffReason'>, autoOffReason: string | null): FeatureSwitchState {
	if (base.enabled && autoOffReason) {
		return { ...base, enabled: false, source: 'auto-off', reason: `Automatically off: ${autoOffReason}. (Otherwise: ${base.reason})`, autoOffReason };
	}
	return { ...base, autoOffReason };
}

export function featureSwitchOverrideKey(name: string): string {
	return `ft-feature-switch:v1:${name}`;
}

export function featureSwitchAuditKey(name: string): string {
	return `ft-feature-switch-audit:v1:${name}`;
}

export const FEATURE_SWITCH_AUDIT_MAX = 50;
/** Per-isolate cache of overrides: a change reaches every isolate within this many ms. */
export const FEATURE_SWITCH_CACHE_MS = 30_000;

export type FeatureSwitchAction = 'enable' | 'disable' | 'clear';

export type FeatureSwitchAuditEntry = {
	action: FeatureSwitchAction;
	by: string;
	at: string;
	/** Effective state just before the change. */
	before: { enabled: boolean; source: FeatureSwitchSource };
};

export function parseAudit(raw: string | null | undefined): FeatureSwitchAuditEntry[] {
	if (!raw) return [];
	try {
		const list = JSON.parse(raw);
		return Array.isArray(list) ? (list as FeatureSwitchAuditEntry[]) : [];
	} catch {
		return [];
	}
}

/** Newest first, capped at {@link FEATURE_SWITCH_AUDIT_MAX}. */
export function appendAudit(list: FeatureSwitchAuditEntry[], entry: FeatureSwitchAuditEntry): FeatureSwitchAuditEntry[] {
	return [entry, ...list].slice(0, FEATURE_SWITCH_AUDIT_MAX);
}

export function parseFeatureSwitchAction(raw: unknown): FeatureSwitchAction | null {
	return raw === 'enable' || raw === 'disable' || raw === 'clear' ? raw : null;
}