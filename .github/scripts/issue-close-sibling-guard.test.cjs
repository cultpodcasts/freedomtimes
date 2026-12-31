'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const g = require('./issue-close-sibling-guard.cjs');

const OPTIONS = [
  { id: 'in-progress', name: 'In Progress' },
  { id: 'rfr', name: 'Ready For Review' },
  { id: 'done', name: 'Done' },
];
const ID = { owner: 'cultpodcasts', repo: 'freedomtimes', number: 10 };
const pull = (number, body = 'Closes cultpodcasts/freedomtimes#10', extra = {}) => ({
  number,
  body,
  title: `title ${number}`,
  head: { repo: { full_name: 'cultpodcasts/repo' } },
  base: { repo: { full_name: 'cultpodcasts/repo' } },
  author_association: 'OWNER',
  state: 'open',
  merged_at: null,
  ...extra,
});

// pulls: open PRs per repo name. card: its Status (null = not on project 3). states: successive
// issues.get answers, then live. mergedOnGet: PR numbers that pulls.get reports as merged.
function harness({ pulls = {}, linked = [], card = 'Done', states = [], mergedOnGet = [], getErrorAfterReopen, stateReason = 'completed', projectToken = 'p', siblingToken, siblingError, listError } = {}) {
  const calls = { order: [], comments: [], writes: [], warnings: [], failed: [], listed: [] };
  let open = false;
  let status = card;
  const client = (kind) => ({
    paginate: (fn, args) => fn(args),
    rest: {
      pulls: {
        list: async ({ repo }) => {
          calls.listed.push(`${kind}:${repo}`);
          if (kind === 'sibling' && siblingError) throw new Error(siblingError);
          if (listError === repo) throw new Error('rate limited');
          return pulls[repo] ?? [];
        },
        get: async ({ repo, pull_number }) => {
          if (getErrorAfterReopen && open) throw new Error(getErrorAfterReopen);
          return {
            data: mergedOnGet.includes(pull_number)
              ? { state: 'closed', merged_at: 'now' }
              : (pulls[repo] ?? []).find((p) => p.number === pull_number) ?? pull(pull_number),
          };
        },
      },
      issues: {
        get: async () => ({
          data: states.shift() ?? (open ? { state: 'open' } : { state: 'closed', state_reason: stateReason }),
        }),
        createComment: async ({ body }) => {
          calls.order.push('comment');
          calls.comments.push(body);
          return { data: { id: 1 } };
        },
        updateComment: async () => {},
        deleteComment: async () => {},
        update: async ({ state }) => {
          calls.order.push(state === 'open' ? 'reopen' : 'reclose');
          open = state === 'open';
        },
      },
    },
    graphql: async (query, vars) => {
      if (query.includes('closedByPullRequestsReferences')) {
        return { repository: { issue: { closedByPullRequestsReferences: { pageInfo: {}, nodes: linked } } } };
      }
      if (query.includes('updateProjectV2ItemFieldValue')) {
        status = OPTIONS.find((o) => o.id === vars.option).name;
        calls.writes.push(status);
        return {};
      }
      const project = { id: 'P', number: 3, owner: { login: 'cultpodcasts' }, field: { id: 'F', options: OPTIONS } };
      const nodes = card === null ? [] : [{ id: 'I', project, fieldValueByName: { name: status } }];
      return { repository: { issue: { state: open ? 'OPEN' : 'CLOSED', projectItems: { nodes } } } };
    },
  });
  const args = {
    github: client('token'),
    context: { repo: { owner: ID.owner, repo: ID.repo }, payload: { issue: { number: ID.number } } },
    core: { info: () => {}, warning: (m) => calls.warnings.push(m), setFailed: (m) => calls.failed.push(m) },
    getOctokit: (token) => client(token === siblingToken ? 'sibling' : 'board'),
    projectToken,
    siblingToken,
    sleep: async () => {},
  };
  return { args, calls, get status() { return status; } };
}

test('closing keywords: bare #N only in this repo, qualified from anywhere, never Refs or code', () => {
  const here = { ...ID, prRepo: 'cultpodcasts/freedomtimes' };
  const there = { ...ID, prRepo: 'cultpodcasts/emdash-newsletter' };
  assert.equal(g.closesIssue('Closes #10', here), true);
  assert.equal(g.closesIssue('Closes #10', there), false);
  assert.equal(g.closesIssue('Fixes cultpodcasts/freedomtimes#10.', there), true);
  assert.equal(g.closesIssue('resolved: https://github.com/cultpodcasts/freedomtimes/issues/10', there), true);
  assert.equal(g.closesIssue('Refs cultpodcasts/freedomtimes#10, see #10', here), false);
  assert.equal(g.closesIssue('Closes #100', here), false);
  assert.equal(g.closesIssue('`Closes #10` <!-- Closes #10 -->', here), false);
  assert.equal(g.closesIssue('``Closes #10`` or\n~~~\nCloses #10\n~~~\n> Closes #10', here), false);
  assert.equal(g.closesIssue('Run `x`.\nCloses #10\nThen ``y``.', here), true);
});

test('project 3, back to In Progress', () => {
  assert.equal(g.BOARD_NUMBER, 3);
  assert.equal(g.REOPEN_STATUS, 'In Progress');
});

test('open newsletter PR: comment, then reopen, card to In Progress', async () => {
  const h = harness({ pulls: { 'emdash-newsletter': [pull(5)] } });
  const r = await g.run(h.args);
  assert.equal(r.reopened, true);
  assert.deepEqual(h.calls.order, ['comment', 'reopen']);
  assert.match(h.calls.comments[0], /cultpodcasts\/emdash-newsletter#5/);
  assert.doesNotMatch(h.calls.comments[0], /title 5/);
  assert.equal(h.status, 'In Progress');
});

test('a card that never reached Done is also put back to In Progress', async () => {
  const h = harness({ pulls: { freedomtimes: [pull(5, 'Closes #10')] }, card: 'Ready For Review' });
  await g.run(h.args);
  assert.equal(h.status, 'In Progress');
});

test('a Development link counts, even with no keyword in any listed PR', async () => {
  assert.equal((await g.run(harness({ linked: [link(false, 'NONE')] }).args)).reopened, true);
});

const link = (isCrossRepository, authorAssociation) => ({
  number: 7,
  state: 'OPEN',
  isCrossRepository,
  authorAssociation,
  repository: { nameWithOwner: 'cultpodcasts/website' },
});

test("an outsider's fork PR never reopens: neither listed nor as a Development link", async () => {
  for (const association of ['NONE', 'CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR']) {
    const fork = { head: { repo: { full_name: 'stranger/freedomtimes' } }, author_association: association };
    const deletedFork = { head: { repo: null }, author_association: association };
    const h = harness({
      pulls: { freedomtimes: [pull(5, 'Closes #10', fork)], 'emdash-newsletter': [pull(6, undefined, deletedFork)] },
      linked: [link(true, association)],
    });
    assert.equal((await g.run(h.args)).reopened, false);
    assert.deepEqual(h.calls.order, []);
  }
});

test('a fork PR by a trusted author and a same-repo bot branch both count', async () => {
  const fork = { head: { repo: { full_name: 'someone/freedomtimes' } } };
  for (const association of ['OWNER', 'MEMBER', 'COLLABORATOR']) {
    const h = harness({ pulls: { freedomtimes: [pull(5, 'Closes #10', { ...fork, author_association: association })] } });
    assert.equal((await g.run(h.args)).reopened, true);
    assert.equal((await g.run(harness({ linked: [link(true, association)] }).args)).reopened, true);
  }
  const bot = harness({ pulls: { freedomtimes: [pull(5, 'Closes #10', { author_association: 'NONE' })] } });
  assert.equal((await g.run(bot.args)).reopened, true);
});

test('a skipped or failed private repo leaves the card where it is', async () => {
  for (const options of [{}, { siblingToken: 's', siblingError: 'Bad credentials' }]) {
    const h = harness({ card: 'In Progress', ...options });
    assert.equal((await g.run(h.args)).settled, false);
    assert.equal(h.status, 'In Progress');
  }
});

test('a failed re-check after the reopen still moves the card and fails the job', async () => {
  const h = harness({ pulls: { freedomtimes: [pull(5)] }, getErrorAfterReopen: 'boom' });
  assert.equal((await g.run(h.args)).reopened, true);
  assert.equal(h.status, 'In Progress');
  assert.match(h.calls.failed.join(), /boom/);
});

test('no open PR: stays closed and a card left on In Progress goes to Done', async () => {
  const h = harness({ card: 'In Progress', siblingToken: 's' });
  const r = await g.run(h.args);
  assert.deepEqual([r.reopened, r.settled, h.status], [false, true, 'Done']);
  assert.deepEqual(h.calls.order, []);
});

test('not planned and duplicate closes are never touched', async () => {
  for (const stateReason of ['not_planned', 'duplicate']) {
    const h = harness({ pulls: { freedomtimes: [pull(5)] }, stateReason });
    assert.equal((await g.run(h.args)).skipped, 'not-completed');
    assert.deepEqual(h.calls.order, []);
    assert.deepEqual(h.calls.writes, []);
  }
});

test('already reopened by an earlier run: no side effects', async () => {
  const h = harness({ pulls: { freedomtimes: [pull(5)] }, states: [{ state: 'open' }] });
  assert.equal((await g.run(h.args)).skipped, 'issue-open');
  assert.deepEqual(h.calls.order, []);
});

test('every PR merged since the lookup: stays closed', async () => {
  const h = harness({ pulls: { freedomtimes: [pull(5)] }, mergedOnGet: [5] });
  assert.equal((await g.run(h.args)).reopened, false);
  assert.deepEqual(h.calls.order, []);
});

test('without PROJECT_TOKEN: still reopens, warns and says so on the issue', async () => {
  const h = harness({ pulls: { freedomtimes: [pull(5)] }, projectToken: '' });
  const r = await g.run(h.args);
  assert.equal(r.reopened, true);
  assert.deepEqual(h.calls.writes, []);
  assert.match(h.calls.warnings.join(), /PROJECT_TOKEN/);
  assert.match(h.calls.comments[1], /not moved/);
});

test('without SIBLING_READ_TOKEN: the private repo is skipped with a warning', async () => {
  const h = harness();
  await g.run(h.args);
  assert.match(h.calls.warnings.join(), /freedomtimes-agents were not checked.*SIBLING_READ_TOKEN/);
  assert.deepEqual(h.calls.listed, ['token:freedomtimes', 'token:emdash-newsletter']);
});

test('private repo PR reopens the issue without publishing its title', async () => {
  const h = harness({ pulls: { 'freedomtimes-agents': [pull(9)] }, siblingToken: 's' });
  assert.equal((await g.run(h.args)).reopened, true);
  assert.match(h.calls.comments[0], /cultpodcasts\/freedomtimes-agents#9/);
  assert.doesNotMatch(h.calls.comments[0], /title 9/);
});

test('failed private lookup fails the job but still guards the public repos', async () => {
  const h = harness({ pulls: { freedomtimes: [pull(5)] }, siblingToken: 's', siblingError: 'Bad credentials' });
  assert.equal((await g.run(h.args)).reopened, true);
  assert.match(h.calls.failed.join(), /Bad credentials/);
});

test('failed public lookup fails the job, never a silent "no open PRs"', async () => {
  const h = harness({ listError: 'emdash-newsletter' });
  await assert.rejects(() => g.run(h.args), /rate limited/);
  assert.deepEqual(h.calls.order, []);
});
