// Tests for scripts/ci-tfc-workspace-lock.sh (PR #212): the HCP Terraform workspace-lock preflight
// and cleanup used by terraform-production.yml and terraform-staging.yml. A fake curl on PATH
// plays HCP Terraform, so this runs with no network and no secrets (ci-guards.yml).
// Run: node --test scripts/ci-tfc-workspace-lock.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./ci-tfc-workspace-lock.sh', import.meta.url));
const TOKEN = 'fake-tfc-token-never-printed-0123456789';

// Fake curl: logs its argv (one call per line), serves call-<n>.{status,body,exit} in order,
// and checks the -H @file header carries the bearer token.
const FAKE_CURL = [
	'#!/usr/bin/env bash',
	'set -u',
	'n=$(( $(cat "$FAKE_DIR/count" 2>/dev/null || echo 0) + 1 ))',
	'echo "$n" > "$FAKE_DIR/count"',
	'printf "%s " "$@" >> "$FAKE_DIR/argv.log"; echo >> "$FAKE_DIR/argv.log"',
	'out=""; prev=""',
	'for a in "$@"; do',
	'  if [ "$prev" = "-o" ]; then out="$a"; fi',
	'  if [ "$prev" = "-H" ] && [ "${a:0:1}" = "@" ]; then cat "${a:1}" >> "$FAKE_DIR/headers.log"; fi',
	'  prev="$a"',
	'done',
	'status=$(cat "$FAKE_DIR/call-$n.status" 2>/dev/null || echo 000)',
	'code=$(cat "$FAKE_DIR/call-$n.exit" 2>/dev/null || echo 0)',
	'if [ -n "$out" ] && [ -f "$FAKE_DIR/call-$n.body" ]; then cp "$FAKE_DIR/call-$n.body" "$out"; fi',
	'printf "%s" "$status"',
	'exit "$code"',
	'',
].join('\n');

const ws = (locked, id = 'ws-AbC123') => JSON.stringify({ data: { id, attributes: { locked } } });

/**
 * @param {'preflight'|'cleanup'} mode
 * @param {Array<{status: string, exit?: number, body?: string}>} calls
 */
function run(mode, calls) {
	const dir = mkdtempSync(join(tmpdir(), 'ft-tfc-lock-'));
	try {
		const bin = join(dir, 'bin');
		spawnSync('mkdir', ['-p', bin]);
		writeFileSync(join(bin, 'curl'), FAKE_CURL);
		chmodSync(join(bin, 'curl'), 0o755);
		calls.forEach((c, i) => {
			writeFileSync(join(dir, 'call-' + (i + 1) + '.status'), c.status);
			writeFileSync(join(dir, 'call-' + (i + 1) + '.exit'), String(c.exit ?? 0));
			if (c.body !== undefined) writeFileSync(join(dir, 'call-' + (i + 1) + '.body'), c.body);
		});
		const res = spawnSync('bash', [SCRIPT, mode], {
			encoding: 'utf8',
			env: {
				PATH: bin + ':' + process.env.PATH,
				FAKE_DIR: dir,
				TF_TOKEN_app_terraform_io: TOKEN,
				TFC_ORG: 'freedomtimes',
				TFC_WORKSPACE: 'freedomtimes-test',
				TFC_RUN_LABEL: 'test',
				TFC_SETTLE_SECONDS: '0',
			},
		});
		const read = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : '');
		return {
			code: res.status,
			out: res.stdout + res.stderr,
			argv: read('argv.log').trim().split('\n').filter(Boolean),
			headers: read('headers.log'),
		};
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

describe('ci-tfc-workspace-lock.sh preflight', () => {
	it('passes when the workspace is unlocked, with bounded curl and no token in argv or output', () => {
		const r = run('preflight', [{ status: '200', body: ws(false) }]);
		assert.equal(r.code, 0, r.out);
		assert.match(r.out, /workspace_id=ws-AbC123 locked=false/);
		assert.equal(r.argv.length, 1);
		for (const flag of ['--connect-timeout 10', '--max-time 20', '--retry 2', '--retry-all-errors', '--retry-max-time 60', '--fail-with-body']) {
			assert.ok(r.argv[0].includes(flag), 'missing ' + flag + ' in: ' + r.argv[0]);
		}
		assert.ok(r.argv[0].includes('/organizations/freedomtimes/workspaces/freedomtimes-test'));
		assert.ok(!r.argv[0].includes(TOKEN), 'token leaked into argv');
		assert.ok(!r.out.includes(TOKEN), 'token leaked into output');
		assert.match(r.headers, new RegExp('Authorization: Bearer ' + TOKEN));
	});

	it('fails fast with "HCP Terraform unreachable" when there is no HTTP response', () => {
		const r = run('preflight', [{ status: '000', exit: 28 }]);
		assert.equal(r.code, 1);
		assert.match(r.out, /::error title=HCP Terraform unreachable::.*curl exit 28/);
		assert.ok(!r.out.includes(TOKEN));
	});

	it('fails with an API error (not silently) on HTTP 401', () => {
		const r = run('preflight', [{ status: '401', exit: 22, body: JSON.stringify({ errors: [{ status: '401', title: 'unauthorized' }] }) }]);
		assert.equal(r.code, 1);
		assert.match(r.out, /::error title=HCP Terraform API error::.*HTTP 401.*unauthorized/);
	});

	it('fails when .data.id is null', () => {
		const r = run('preflight', [{ status: '200', body: JSON.stringify({ data: null }) }]);
		assert.equal(r.code, 1);
		assert.match(r.out, /without a valid workspace id \(\.data\.id is 'null'\)/);
	});

	it('fails when locked is not true or false', () => {
		const r = run('preflight', [{ status: '200', body: JSON.stringify({ data: { id: 'ws-AbC123', attributes: {} } }) }]);
		assert.equal(r.code, 1);
		assert.match(r.out, /locked='null', expected true or false/);
	});

	it('unlocks a stale lock before init', () => {
		const r = run('preflight', [{ status: '200', body: ws(true) }, { status: '200', body: ws(false) }]);
		assert.equal(r.code, 0, r.out);
		assert.equal(r.argv.length, 2);
		assert.match(r.argv[1], /-X POST/);
		assert.match(r.argv[1], /\/workspaces\/ws-AbC123\/actions\/unlock/);
		assert.match(r.argv[1], /Auto-unlock stale lock before test workflow run/);
	});

	it('fails when the stale-lock unlock is unreachable', () => {
		const r = run('preflight', [{ status: '200', body: ws(true) }, { status: '000', exit: 28 }]);
		assert.equal(r.code, 1);
		assert.match(r.out, /::error title=HCP Terraform unreachable::POST unlock workspace ws-AbC123/);
	});

	it('409 on the unlock, then the re-read shows unlocked (a retried POST that landed): passes', () => {
		const r = run('preflight', [
			{ status: '200', body: ws(true) },
			{ status: '409', exit: 22, body: JSON.stringify({ errors: [{ status: '409', title: 'conflict' }] }) },
			{ status: '200', body: ws(false) },
		]);
		assert.equal(r.code, 0, r.out);
		assert.equal(r.argv.length, 3);
		assert.match(r.argv[2], /-X GET/);
		assert.match(r.out, /HTTP 409; re-reading workspace ws-AbC123/);
		assert.match(r.out, /Workspace ws-AbC123 is confirmed unlocked/);
		assert.doesNotMatch(r.out, /::error|::warning/);
	});

	it('409 on the unlock, then still locked (another user or run): preflight fails fast and says so', () => {
		const r = run('preflight', [{ status: '200', body: ws(true) }, { status: '409', exit: 22, body: '{}' }, { status: '200', body: ws(true) }]);
		assert.equal(r.code, 1);
		assert.match(r.out, /::error title=HCP Terraform workspace locked::workspace ws-AbC123 is locked by another user or run \(unlock answered 409\)/);
		assert.doesNotMatch(r.out, /confirmed unlocked/);
	});

	it('409 on the unlock, then the re-read fails: preflight fails with that error', () => {
		const r = run('preflight', [{ status: '200', body: ws(true) }, { status: '409', exit: 22, body: '{}' }, { status: '000', exit: 28 }]);
		assert.equal(r.code, 1);
		assert.match(r.out, /::error title=HCP Terraform unreachable::GET workspace/);
	});

	it('still fails on other unlock HTTP errors (403)', () => {
		const r = run('preflight', [{ status: '200', body: ws(true) }, { status: '403', exit: 22, body: '{}' }]);
		assert.equal(r.code, 1);
		assert.match(r.out, /::error title=HCP Terraform API error::POST unlock workspace ws-AbC123: HTTP 403/);
	});

	it('refuses to run without a token or with an unknown mode', () => {
		const noArg = spawnSync('bash', [SCRIPT, 'nope'], { encoding: 'utf8' });
		assert.equal(noArg.status, 2);
		const noToken = spawnSync('bash', [SCRIPT, 'preflight'], {
			encoding: 'utf8',
			env: { PATH: process.env.PATH, TFC_ORG: 'o', TFC_WORKSPACE: 'w' },
		});
		assert.equal(noToken.status, 1);
		assert.match(noToken.stdout, /HCP Terraform token missing/);
	});
});

describe('ci-tfc-workspace-lock.sh cleanup', () => {
	it('does nothing when already unlocked', () => {
		const r = run('cleanup', [{ status: '200', body: ws(false) }]);
		assert.equal(r.code, 0, r.out);
		assert.match(r.out, /Workspace already unlocked/);
		assert.equal(r.argv.length, 1);
	});

	it('unlocks a lock still held at job end', () => {
		const r = run('cleanup', [{ status: '200', body: ws(true) }, { status: '200', body: '{}' }]);
		assert.equal(r.code, 0, r.out);
		assert.match(r.argv[1], /Auto-unlock cleanup after test workflow run/);
	});

	it('only warns when the cleanup unlock POST fails (best effort)', () => {
		const r = run('cleanup', [{ status: '200', body: ws(true) }, { status: '000', exit: 7 }]);
		assert.equal(r.code, 0, r.out);
		assert.match(r.out, /::warning title=HCP Terraform unreachable::POST cleanup unlock/);
	});

	it('409 on the cleanup unlock, then the re-read shows unlocked: passes with no warning', () => {
		const r = run('cleanup', [{ status: '200', body: ws(true) }, { status: '409', exit: 22, body: '{}' }, { status: '200', body: ws(false) }]);
		assert.equal(r.code, 0, r.out);
		assert.match(r.out, /confirmed unlocked/);
		assert.doesNotMatch(r.out, /::warning|::error/);
	});

	it('409 on the cleanup unlock, then still locked: warns and leaves the lock alone', () => {
		const r = run('cleanup', [{ status: '200', body: ws(true) }, { status: '409', exit: 22, body: '{}' }, { status: '200', body: ws(true) }]);
		assert.equal(r.code, 0, r.out);
		assert.match(r.out, /::warning title=HCP Terraform workspace locked::workspace ws-AbC123 is locked by another user or run \(unlock answered 409\); leaving that lock alone\./);
		assert.doesNotMatch(r.out, /::error/);
		assert.equal(r.argv.filter((a) => /-X POST/.test(a)).length, 1, 'no second unlock attempt');
	});

	it('409 on the cleanup unlock, then the re-read fails: only warns', () => {
		const r = run('cleanup', [{ status: '200', body: ws(true) }, { status: '409', exit: 22, body: '{}' }, { status: '000', exit: 28 }]);
		assert.equal(r.code, 0, r.out);
		assert.match(r.out, /::warning title=HCP Terraform unreachable::GET workspace/);
		assert.doesNotMatch(r.out, /::error/);
	});

	it('fails when the lock state cannot be read', () => {
		const r = run('cleanup', [{ status: '000', exit: 28 }]);
		assert.equal(r.code, 1);
		assert.match(r.out, /::error title=HCP Terraform unreachable::GET workspace/);
	});
});

describe('terraform-*.yml use the bounded lock helper', () => {
	for (const env of ['production', 'staging']) {
		const wf = readFileSync(fileURLToPath(new URL('../.github/workflows/terraform-' + env + '.yml', import.meta.url)), 'utf8');
		const step = (name) => wf.match(new RegExp('- name: ' + name + '\\n([\\s\\S]*?)(?=\\n      - name: |$)'))?.[1] ?? '';

		it(env + ': preflight runs the helper with an id and a step timeout', () => {
			const pre = step('Preflight Unlock Stale TFC Lock');
			assert.match(pre, /id: tfc_preflight/);
			assert.match(pre, /timeout-minutes: 3\n/);
			assert.match(pre, /TFC_WORKSPACE: freedomtimes-/ );
			assert.match(pre, /ci-tfc-workspace-lock\.sh" preflight/);
		});

		it(env + ': cleanup runs only after a successful preflight', () => {
			const post = step('Cleanup Unlock TFC Workspace');
			assert.match(post, /if: always\(\) && steps\.tfc_preflight\.outcome == 'success'/);
			// Cleanup can make the same GET + unlock POST as the preflight, so the same cap.
			assert.match(post, /timeout-minutes: 3\n/);
			assert.match(post, /ci-tfc-workspace-lock\.sh" cleanup/);
		});

		it(env + ': no unbounded curl to HCP Terraform is left in the workflow', () => {
			for (const line of wf.split('\n').filter((l) => /\bcurl\b/.test(l))) {
				assert.doesNotMatch(line, /app\.terraform\.io|API_BASE/, 'unbounded HCP Terraform curl: ' + line.trim());
			}
		});
	}
});
