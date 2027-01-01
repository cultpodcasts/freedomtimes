// Issue close sibling guard (logic for .github/workflows/issue-close-sibling-guard.yml, #333).
// Approach taken from cultpodcasts/RedditPodcastPoster's guard of the same name.
//
// GitHub closes an issue when ANY pull request that closes it merges. A Freedom Times ticket can
// have pull requests in several repos and stays open until all of them are merged: when one is
// still open, reopen the issue and put its card on project 3 back to In Progress.
//
// "A PR for the issue" is an OPEN pull request that is either
//   1. a Development link (closing keyword in the PR body, or linked by hand), or
//   2. in one of SIBLING_REPOS, with `Closes|Fixes|Resolves` for this issue in its live title or
//      body (`#N` only inside this repo; `owner/repo#N` or the issue URL from anywhere).
// `Refs` and prose mentions do not count.
// Either way the PR must be trusted: its head branch is in the base repo (needs write access), or
// its author is OWNER, MEMBER or COLLABORATOR. These repos are public; an outsider's fork PR must
// not be able to reopen issues.
//
// A lookup that cannot complete fails the job; it is never reported as "no open PRs".
// Only issues closed as completed (or with no reason) are guarded, never not_planned / duplicate.
//
// Tokens: GITHUB_TOKEN reads this repo and public repos, comments and reopens. It cannot write a
// user-owned project (PROJECT_TOKEN) or read a private repo (SIBLING_READ_TOKEN). Without them the
// issue is still reopened and the job warns.

'use strict';

const BOARD_OWNER = 'cultpodcasts';
const BOARD_NUMBER = 3;
const REOPEN_STATUS = 'In Progress';
const DONE_STATUS = 'Done';
const SIBLING_REPOS = [
  { name: 'freedomtimes' },
  { name: 'emdash-newsletter' },
  { name: 'freedomtimes-agents', private: true },
];

const CLOSING = '(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)';

function escapeRegExp(t) {
  return t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const TRUSTED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

// Does a PR's title + body carry a closing keyword for owner/repo#number? HTML comments, fenced
// blocks, code spans and quoted lines are ignored. `prRepo` is the PR's "owner/name".
function closesIssue(text, { owner, repo, number, prRepo }) {
  if (!text) return false;
  const prose = String(text)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/(```|~~~)[\s\S]*?\1/g, ' ')
    .replace(/(?<!`)(`+)(?!`)[^\n]*?(?<!`)\1(?!`)/g, ' ')
    .replace(/^[ \t]*>.*$/gm, ' ');
  const full = escapeRegExp(`${owner}/${repo}`);
  const refs = [`${full}#${number}`, `https?://github\\.com/${full}/issues/${number}`];
  if (prRepo?.toLowerCase() === `${owner}/${repo}`.toLowerCase()) refs.push(`#${number}`);
  return new RegExp(`(?:^|[^\\w])${CLOSING}:?\\s+(?:${refs.join('|')})(?![\\w/])`, 'i').test(prose);
}

const LINKS_QUERY = `
  query($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      issue(number: $number) {
        closedByPullRequestsReferences(first: 100, includeClosedPrs: true) {
          pageInfo { hasNextPage }
          nodes { number state isCrossRepository authorAssociation repository { nameWithOwner isPrivate } }
        }
      }
    }
  }
`;

async function developmentLinks(github, { owner, repo, number }) {
  const res = await github.graphql(LINKS_QUERY, { owner, repo, number });
  const links = res?.repository?.issue?.closedByPullRequestsReferences;
  if (!links) throw new Error(`issue ${owner}/${repo}#${number} not found via GraphQL`);
  if (links.pageInfo?.hasNextPage) throw new Error('more than 100 linked pull requests; refusing to guess');
  return (links.nodes ?? [])
    .filter((p) => p?.state === 'OPEN' && p.repository?.nameWithOwner?.split('/')[0].toLowerCase() === owner.toLowerCase())
    .filter((p) => p.isCrossRepository === false || TRUSTED_ASSOCIATIONS.has(p.authorAssociation))
    .map((p) => ({ repo: p.repository.nameWithOwner, number: p.number, private: Boolean(p.repository.isPrivate) }));
}

// Every open PR of one sibling repo that closes the issue. Listed rather than searched: no index
// lag and no query syntax to get wrong.
async function closingPullRequests(client, sibling, { owner, repo, number }) {
  const prRepo = `${owner}/${sibling.name}`;
  const pulls = await client.paginate(client.rest.pulls.list, {
    owner,
    repo: sibling.name,
    state: 'open',
    per_page: 100,
  });
  return pulls
    .filter((p) => p.head?.repo?.full_name === p.base.repo.full_name || TRUSTED_ASSOCIATIONS.has(p.author_association))
    .filter((p) => closesIssue(`${p.title ?? ''}\n${p.body ?? ''}`, { owner, repo, number, prRepo }))
    .map((p) => ({ repo: prRepo, number: p.number, private: Boolean(sibling.private) }));
}

// Returns the open PRs for the issue, the private repos that were skipped for want of a token, and
// the private repos whose lookup failed. A failure on this repo or a public sibling throws.
async function findOpenCompanions({ github, siblingClient, ...ids }) {
  const found = await developmentLinks(github, ids);
  const unchecked = [];
  const failed = [];
  for (const sibling of SIBLING_REPOS) {
    const full = `${ids.owner}/${sibling.name}`;
    if (!sibling.private) {
      found.push(...(await closingPullRequests(github, sibling, ids)));
    } else if (!siblingClient) {
      unchecked.push(full);
    } else {
      try {
        found.push(...(await closingPullRequests(siblingClient, sibling, ids)));
      } catch (e) {
        failed.push(`${full}: ${e.message || e}`);
      }
    }
  }
  const byKey = new Map(found.map((p) => [`${p.repo}#${p.number}`.toLowerCase(), p]));
  return { companions: [...byKey.values()], unchecked, failed };
}

// Re-read each PR's live state (the lookup may be seconds old).
async function stillOpen({ github, siblingClient }, companions) {
  const open = [];
  for (const p of companions) {
    const [owner, repo] = p.repo.split('/');
    const client = p.private && siblingClient ? siblingClient : github;
    const pr = (await client.rest.pulls.get({ owner, repo, pull_number: p.number })).data;
    if (pr.state === 'open' && !pr.merged_at) open.push(p);
  }
  return open;
}

// PR titles are left out: in a bot comment they could mention people or render links, and a private
// repo's title must not be published. `owner/repo#N` links by itself.
function buildComment(companions) {
  const list = companions.map((p) => `${p.repo}#${p.number}`).join(', ');
  return (
    `Reopened automatically: this was closed while these pull requests for it were still open: ${list}.\n\n` +
    'The ticket stays open until all of its pull requests are merged or closed. To close it anyway, ' +
    'close it as "not planned", or close or unlink the pull requests first.'
  );
}

const ITEMS_QUERY = `
  query($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      issue(number: $number) {
        state
        projectItems(first: 20, includeArchived: true) {
          nodes {
            id
            project {
              id
              number
              owner { ... on User { login } ... on Organization { login } }
              field(name: "Status") { ... on ProjectV2SingleSelectField { id options { id name } } }
            }
            fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
          }
        }
      }
    }
  }
`;

const SET_STATUS = `
  mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) {
    updateProjectV2ItemFieldValue(input: {
      projectId: $project, itemId: $item, fieldId: $field,
      value: { singleSelectOptionId: $option }
    }) { projectV2Item { id } }
  }
`;

// The issue's live state and its card on project 3, with a setter for the card's Status.
async function readCard(graphql, ids) {
  const issue = (await graphql(ITEMS_QUERY, ids)).repository?.issue;
  const item = issue?.projectItems?.nodes?.find(
    (n) => n?.project?.number === BOARD_NUMBER && n.project.owner?.login === BOARD_OWNER
  );
  if (!item) return { error: `issue is not on ${BOARD_OWNER} project ${BOARD_NUMBER}` };
  const field = item.project.field;
  const set = async (name) => {
    const option = field?.options?.find((o) => o.name === name);
    if (!option) throw new Error(`no "${name}" option on the Status field`);
    await graphql(SET_STATUS, { project: item.project.id, item: item.id, field: field.id, option: option.id });
  };
  return { state: issue.state, status: item.fieldValueByName?.name ?? null, set };
}

// Put the reopened issue's card on In Progress. A project's "Item closed" workflow can set Done
// after this job's write, so read back until it has held twice. If the issue is closed again
// meanwhile (the last PR merged), the card goes to Done instead.
async function moveCardToInProgress({ graphql, ids, sleep, attempts = 6, delayMs = 5000 }) {
  let held = 0;
  let wrote = false;
  for (let i = 0; i < attempts; i++) {
    const card = await readCard(graphql, ids);
    if (card.error) return { moved: false, reason: card.error };
    if (card.state !== 'OPEN') {
      if (wrote && card.status !== DONE_STATUS) await card.set(DONE_STATUS);
      return { moved: false, closedAgain: true };
    }
    if (card.status === REOPEN_STATUS) {
      if (++held >= 2) return { moved: true };
    } else if (wrote && card.status && card.status !== DONE_STATUS) {
      return { moved: true }; // someone moved it on since; leave it
    } else {
      await card.set(REOPEN_STATUS);
      wrote = true;
      held = 0;
    }
    if (i < attempts - 1) await sleep(delayMs);
  }
  return held >= 1 ? { moved: true } : { moved: false, reason: 'the status kept reverting' };
}

// Closed with no open PRs left: the ticket is complete, so its card belongs on Done. Without this
// a card this guard put on In Progress would stay there after the last PR merges.
async function settleClosedCard(graphql, ids) {
  const card = await readCard(graphql, ids);
  if (card.error || card.state === 'OPEN' || !card.status || card.status === DONE_STATUS) return false;
  await card.set(DONE_STATUS);
  return true;
}

// 'open', 'closed' (guarded), or 'other' (not_planned, duplicate or any later reason: untouched).
async function liveIssueState(github, { owner, repo, number }) {
  const data = (await github.rest.issues.get({ owner, repo, issue_number: number })).data;
  if (data.state !== 'closed') return 'open';
  return data.state_reason === 'completed' || !data.state_reason ? 'closed' : 'other';
}

async function run({
  github,
  context,
  core,
  getOctokit,
  projectToken,
  siblingToken,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  const { owner, repo } = context.repo;
  const number = context.payload.issue.number;
  const ids = { owner, repo, number };
  const full = `${owner}/${repo}#${number}`;
  // getOctokit is only injected by actions/github-script v9+.
  const clientFor = (token) => (token && typeof getOctokit === 'function' ? getOctokit(token) : null);
  const board = clientFor(projectToken);
  const siblingClient = clientFor(siblingToken);
  const skip = (reason) => {
    core.info(`${full}: ${reason}; nothing to do.`);
    return { reopened: false, skipped: reason };
  };

  // Runs are serialised per issue, so an earlier run may already have reopened it.
  const initial = await liveIssueState(github, ids);
  if (initial !== 'closed') return skip(initial === 'open' ? 'issue-open' : 'not-completed');

  const lookup = await findOpenCompanions({ github, siblingClient, ...ids });
  if (lookup.unchecked.length) {
    core.warning(`Open PRs in ${lookup.unchecked.join(', ')} were not checked: the SIBLING_READ_TOKEN secret is not set.`);
  }
  if (lookup.failed.length) core.setFailed(`Open-PR lookup failed for ${lookup.failed.join('; ')}`);

  // Immediately before any side effect: live issue and PR states.
  const before = await liveIssueState(github, ids);
  if (before !== 'closed') return skip(before === 'open' ? 'issue-open' : 'not-completed');
  const open = await stillOpen({ github, siblingClient }, lookup.companions);

  if (open.length === 0) {
    core.info(`No open PR for ${full}; left closed.`);
    let settled = false;
    // A repo that was not checked may still have an open PR: leave the card where it is.
    if (board && !lookup.failed.length && !lookup.unchecked.length) {
      try {
        settled = await settleClosedCard(board.graphql, ids);
      } catch (e) {
        core.warning(`Could not check the project card for ${full}: ${e.message || e}`);
      }
    }
    return { reopened: false, settled };
  }

  // Comment before reopening, so it cannot list a PR that had merged by the time of the reopen.
  const comment = (await github.rest.issues.createComment({ owner, repo, issue_number: number, body: buildComment(open) }))
    .data;
  try {
    await github.rest.issues.update({ owner, repo, issue_number: number, state: 'open', state_reason: 'reopened' });
  } catch (e) {
    // Do not leave "Reopened automatically" on an issue that stayed closed.
    await github.rest.issues.deleteComment({ owner, repo, comment_id: comment.id }).catch(() => {});
    throw new Error(`reopen of ${full} failed: ${e.message || e}`);
  }
  core.info(`Reopened ${full}; open: ${open.map((p) => `${p.repo}#${p.number}`).join(', ')}.`);

  // A PR that merged between the check and the reopen could not close the then-closed issue.
  let allGone = false;
  try {
    allGone = (await stillOpen({ github, siblingClient }, open)).length === 0;
  } catch (e) {
    // The issue is already open again, so still move the card; a re-run would skip it.
    core.setFailed(`Could not re-check the pull requests for ${full} after reopening: ${e.message || e}`);
  }
  if (allGone) {
    await github.rest.issues.update({ owner, repo, issue_number: number, state: 'closed', state_reason: 'completed' });
    await github.rest.issues.updateComment({
      owner,
      repo,
      comment_id: comment.id,
      body: `${buildComment(open)}\n\n**Update:** they merged or closed while this was being reopened, so the issue was closed again.`,
    });
    return { reopened: false, reclosed: true };
  }

  let card = { moved: false, reason: 'the PROJECT_TOKEN secret is not set (or github-script is older than v9)' };
  if (board) {
    try {
      card = await moveCardToInProgress({ graphql: board.graphql, ids, sleep });
    } catch (e) {
      card = { moved: false, reason: `project update failed: ${e.message || e}` };
    }
  }
  if (!card.moved && !card.closedAgain) {
    core.warning(`Project card for ${full} not moved: ${card.reason}`);
    if ((await liveIssueState(github, ids)) === 'open') {
      await github.rest.issues.createComment({
        owner,
        repo,
        issue_number: number,
        body: `The project card was not moved (${card.reason}). Set its Status to ${REOPEN_STATUS} by hand.`,
      });
    }
  }
  return { reopened: true, card, companions: open };
}

module.exports = { run, closesIssue, buildComment, BOARD_NUMBER, REOPEN_STATUS, SIBLING_REPOS };
