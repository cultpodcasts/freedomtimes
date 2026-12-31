'use strict';
// review-gate (cultpodcasts/RedditPodcastPoster#1507, #1563): publish a commit status
// `review-gate` on a PR's head SHA. It passes when the PR has the `review-acceptable`
// label AND the latest trusted verdict for the head SHA is a VISIBLE one.
//
// VISIBLE verdict rule (Jon, Dec 2026, after PR #1746 went green on a hidden marker with no
// review text at all): a head is acceptable only when a trusted account (OWNER / MEMBER /
// COLLABORATOR) has posted a PR issue comment or a PR review whose body, as RENDERED, says
//     Acceptable to merge on head <full 40-char head sha>
// ON ITS OWN LINE (only a heading / list / emphasis prefix and a trailing full stop allowed, so
// "NOT acceptable to merge on head <sha>" is no verdict), together with substantive review text
// (at least MIN_REVIEW_CHARS letters and digits and MIN_REVIEW_WORDS distinct words of other rendered
// text; entities decoded, URLs ignored). "Rendered" means HTML comments (an unclosed `<!--`
// hides the rest), link-reference and footnote definitions, quoted (`>`) lines and their lazy
// continuations, fenced / indented code blocks, inline code spans and image syntax are removed,
// and links reduced to their text. A verdict line is indented at most three spaces.
// Fail closed: a body with raw HTML beyond a small allow-list (no attributes but href / open;
// so no hidden, aria-hidden, style, <style>, <textarea>, <template>, unclosed tags) has no
// verdict at all and the status says so.
// The hidden marker `<!-- review-gate: acceptable sha=... -->` NEVER passes the gate on its
// own; the status stays red and its description says what is missing. An Approve review with
// no such visible text is likewise not enough.
//
// Withdrawing is fail-safe, so any of these makes the head red (the latest verdict per SHA
// wins, ordered by created_at / submitted_at; inside one body changes-requested beats
// acceptable):
//   - a trusted CHANGES_REQUESTED review for the head SHA,
//   - the marker `<!-- review-gate: changes-requested sha=<sha> -->` (hidden is fine here),
//   - visible text "Changes requested on head <sha>".
// Withdrawals and "Claude review started" are therefore read from a second, LENIENT rendering
// (cultpodcasts/freedomtimes#251): emphasis, backticked words or SHAs, `[P1]:` prefixes, lazy
// quote continuations and an unclosed `<!--` mid-paragraph do not hide them.
//
// Carry path (#1555): merge-from-base-only tip above an acceptable anchor + label. The anchor's
// acceptable verdict must itself be a visible one (same rule as above).
//
// The label is removed on a new push (`synchronize`, unless carried: see CARRY below) and on
// ANY run where it is present but the head has no acceptable verdict and nothing is carried
// (so a dropped push run self-heals). Removing a PR label needs `pull-requests: write`.
// A non-404 failure (e.g. 403) is logged as a warning and is not fatal: the status is still
// published, and is never success when the label is stale or the verdict is missing
// (cultpodcasts/RedditPodcastPoster#1519). A visible acceptable verdict that arrives in a PR
// review auto-adds the label; one posted as a comment needs the reviewer to add it.
// CARRY (cultpodcasts/RedditPodcastPoster#1555): a head with no verdict of its own still
// passes when it is a chain of PURE merge-from-base commits (see merge-only-tip.cjs) on top
// of a commit whose latest trusted verdict is `acceptable`. The walk follows first parents, at
// most MAX_HOPS hops, and stops at the nearest commit with a trusted verdict: `acceptable`
// carries, `changes-requested` blocks. The label is kept in that case (no human re-mark).
// Filename overlap with main is allowed when the tip absorbs main cleanly (delta subset of the
// base side and tip matches main on every main-touched path), or, when main and the PR both
// edited the same path, when the PR's own diff (its patch, context included, against main) is unchanged by
// the merge (#2004; own-diff rule in merge-only-tip.cjs). Rebases, feature commits, evil or
// divergent merges, an unverifiable listing or an API error do not carry: the label is removed
// on a push as before (an API error keeps the label but fails the status, so a re-run can heal
// it). The chain is recomputed from live PR state on every run; no extra marker is written.
// After publishing the commit status, a non-success state fails the Actions job
// (`core.setFailed`) so the check run is red when the status is red (#1563).
// Comment and review bodies are only matched against the regexes here; they are never passed to
// a shell or a workflow expression. This is a process interlock, not a security boundary: every
// agent and Jon post as the same OWNER account.
// CLAUDE REVIEWS (cultpodcasts/RedditPodcastPoster#2158): when a trusted account has posted
// "Claude review started on head <sha>", the PR stays red until a later "Claude review complete
// on head <sha>", and then until the verdict that counts is no older than that completion.
// Without those lines nothing changes.
//
// REVIEW THREADS (cultpodcasts/RedditPodcastPoster#2091): a head that passes all of the above is
// still red unless EVERY review thread on the PR (outdated ones included) has at least one later
// comment from a trusted account and is resolved. With no threads at all, the verdict that counts must also carry, on its
// own line, "No findings on head <full sha>" (for a carried head, the anchor's). Fail closed: if the
// threads, comments or reviews cannot be read, or there are more than MAX_THREAD_PAGES pages of
// threads, the status is failure. Resolving or unresolving a thread raises no workflow event, so the
// workflow also runs `sweep` on a schedule, which re-evaluates every open PR and posts a status only
// when it differs (GitHub allows 1000 statuses per commit and context). Accepted limits: a sweep
// runs beside event runs, so it can post a slightly older result until the next pass; and it does
// not know that a head was just pushed, so it replaces "New commits ... not carried" with the
// plainer reason.
// The review events are NOT triggers: they run the pull request's own copy of the workflow.
// Ported from cultpodcasts/RedditPodcastPoster (cultpodcasts/freedomtimes#248); the issue numbers above
// are that repo's. merge-only-tip.cjs is byte-identical to its copy. Tests: review-gate.test.cjs.

const { walkMergeOnlyChain } = require('./merge-only-tip.cjs');

const LABEL = 'review-acceptable';
const STATUS_CONTEXT = 'review-gate';
const TRUSTED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const MARKER_RE = /<!--\s*review-gate:\s*(acceptable|changes-requested)\s+sha=([0-9a-fA-F]{40})\s*-->/gi;
// The verdict must be its OWN line: only a markdown heading / list / emphasis prefix before it and
// emphasis / a full stop after it. "This is NOT acceptable to merge on head <sha>" is not a verdict.
const LINE_PREFIX = '^ {0,3}(?:(?:#{1,6}[ \\t]+|[-*+][ \\t]{1,4}|\\d{1,3}[.)][ \\t]{1,4}))?(?:[*_]{1,3}[ \\t]*)?';
const gateLine = (phrase) => new RegExp(`${LINE_PREFIX}${phrase}[ \\t]+([0-9a-f]{40})[*_]{0,3}[ \\t]*[.!]?[ \\t]*$`, 'gim');
const ACCEPT_RE = gateLine('Acceptable to merge on head');
// Loose form, used only to report / withdraw on a body that is not safely renderable.
const LOOSE_ACCEPT_RE = /\bAcceptable to merge on head\s+([0-9a-f]{40})(?![0-9a-f])/gi;
const CHANGES_RE = /\bChanges\s+requested\s+on\s+head\s+([0-9a-f]{40})(?![0-9a-f])/gi;
// Same shape as ACCEPT_RE: its own line.
const NO_FINDINGS_RE = gateLine('No findings on head');
// Claude taking part in a review (#2158). Own line, same prefix rules as NO_FINDINGS_RE.
const CLAUDE_STARTED_RE = gateLine('Claude review started on head');
const CLAUDE_COMPLETE_RE = gateLine('Claude review complete on head');
// Loose form of a start: it only ever holds the PR, so it fails safe.
const LOOSE_CLAUDE_STARTED_RE = /\bClaude review started on head\s+[0-9a-f]{40}(?![0-9a-f])/i;
const THREADS_PER_PAGE = 100;
const MAX_THREAD_PAGES = 10;
// Letters and digits of rendered review text (verdict phrase excluded) a verdict body needs before it counts as a review rather than a stamp.
const MIN_REVIEW_CHARS = 200;
// ...and at least this many DISTINCT words of 3+ letters, so repeated filler does not count.
const MIN_REVIEW_WORDS = 25;
const MAX_DESCRIPTION = 140;

// Block structure, roughly as GitHub (CommonMark + GFM) reads it. There is no Markdown library
// here (the workflow runs these files with no install), so this covers the constructs that decide
// whether a gate line is visible. Two readings share it: the STRICT one (verdicts that can turn
// the gate green) drops whatever might be hidden; the LENIENT one (withdrawals, review starts)
// keeps whatever might be visible.
const LIST_ITEM_RE = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+|$)/;
const QUOTE_RE = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*>/;
// A backtick fence's info string cannot contain a backtick: ```x``` is inline code.
const FENCE_OPEN_RE = /^([ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*)(`{3,}(?=[^`]*$)|~{3,})/;
// A closing fence has no info string: ```js does not close.
const FENCE_CLOSE_RE = /^([ \t]*)(`{3,}|~{3,})[ \t]*$/;
const HEADING_RE = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const BREAK_RE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,}|=+[ \t]*)$/;
// HTML blocks run to the next blank line; no Markdown block starts inside one.
const HTML_BLOCK_RE = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*<\/?(?:address|article|aside|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|ol|optgroup|option|p|param|section|source|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?=[\s/>]|$)/i;
// ...as does any other complete tag alone on its line, unless it would interrupt a paragraph.
const HTML_LONE_TAG_RE = /^ {0,3}<\/?[a-z][a-z0-9-]*(?:\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>[ \t]*$/i;
const LINK_DEFINITION_RE = /^ {0,3}\[(?!\^)[^\]\n]+\]:[ \t]*(?:<[^<>\n]*>|[^\s<]\S*)(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^()]*\)))?[ \t]*$/;
const FOOTNOTE_DEFINITION_RE = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*\[\^[^\]\n]+\]:/;
// A definition that is not finished on its line: a title left open, or nothing after the colon.
const OPEN_DEFINITION_RE = /^ {0,3}\[[^\]\n]+\]:(?:[ \t]*$|[ \t]*(?:<[^<>\n]*>|\S+)[ \t]+["'(])/;
// ...unless the title closes on that line with more text after it, or other text follows the
// destination: GitHub reads that as a paragraph. A backslash can move where a title or destination
// ends, and brackets or an angle destination change what is what: those stay doubtful.
const SPOILT_TITLE_RE = /^ {0,3}\[[^[\]\\\n]+\]:[ \t]*(?!<)\S+[ \t]+(?:"[^"]*"|'[^']*'|\([^()]*\))[ \t]*[^ \t\f\v]/;
const SPOILT_DESTINATION_RE = /^ {0,3}\[[^[\]\\\n]+\]:[ \t]*(?!<)[^ \t\f\v]+[ \t]+[^ \t\f\v"'(]/;
const isNotDefinition = (line) => !line.includes('\\')
  && (SPOILT_TITLE_RE.test(line) || SPOILT_DESTINATION_RE.test(line));
// A line that certainly leaves a paragraph open for the next one.
const PLAIN_TEXT_RE = /^ {0,3}[A-Za-z]/;

// Constructs the walk below does not model. Rather than change how it reads them, the strict
// reading marks the whole body as doubtful (no verdict).
// A definition whose title runs past its line, so hides what follows: in a list item, or with a
// label over two lines or holding an escaped bracket. Matched against the rest of the paragraph.
const HIDING_DEFINITION_RE = /^\[(?!\^)(?:[^[\]\\]|\\[\s\S])+\]:\s*(?:<[^<>\n]*>|\S+)\s+(?:"(?:[^"\\\n]|\\.)*\\?\n|'(?:[^'\\\n]|\\.)*\\?\n|\((?:[^()\\\n]|\\.)*\\?\n)/;
const PLAIN_DEFINITION_START_RE = /^ {0,3}\[[^\]\\\n]+\]:/;
const LIST_MARKERS_RE = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*/;
// `-` or `--` under a paragraph makes it a heading, so a definition on the next line hides.
const SHORT_UNDERLINE_RE = /^[ \t]*--?[ \t]*$/;
const DEFINITION_START_RE = /^\[(?:\\.|[^\]\\])*(?:\]:|\\?$)/;
// An empty item cannot interrupt a paragraph, so an open code span runs on past it.
const EMPTY_ITEM_RE = /^[ \t]*(?:[*+]|\d{1,9}[.)])[ \t]*$/;
// Lines that end an unfinished definition title and may hide what follows the next blank line.
const HIDES_PAST_TITLE_RE = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*(?:`{3}|~{3}|<(?![a-z][a-z0-9+.-]{1,31}:)|\[\^)/i;

// The rest of the paragraph from line i (up to a blank line, or a little over a label's 999).
function paragraphFrom(lines, i, first) {
  let text = first;
  for (let j = i + 1; j < lines.length && lines[j].trim() !== '' && text.length <= 2000; j++) {
    // A second `[` before any `]` means the first one opens no label: stop here (and stay quick).
    if (!text.includes(']') && /(?<!\\)\[/.test(text.slice(1))) break;
    text += `\n${lines[j]}`;
  }
  return text;
}

// Whether the text after a number that cannot start a list reads as a block opener, which GitHub
// shows as plain text. Inline triple backticks and autolinks do not.
function readsAsOpener(rest) {
  if (/^(?:>|`{3,}(?=[^`]*$)|~{3})/.test(rest)) return true;
  AUTOLINK_RE.lastIndex = 0;
  return rest.startsWith('<') && !AUTOLINK_RE.test(rest);
}

const DETAILS_RE = /<details/i;

// The length of the backtick run still open after this line (0: none).
function openBackticks(line, open) {
  for (const [run] of line.matchAll(/`+/g)) {
    if (open === 0) open = run.length;
    else if (run.length === open) open = 0;
  }
  return open;
}

const indentOf = (line) => line.match(/^[ \t]*/)[0].replace(/\t/g, '    ').length;

// Splits a body into the chunks a code span or inline comment cannot cross, leaving out quoted
// lines, code blocks and definitions. Each is { text, literal }; literal: raw HTML, where
// backticks and backslashes mean nothing. keepComments: HTML comment blocks are kept verbatim.
// The strict reading sets .doubtful on the result when it cannot tell what is hidden.
// proseNumbers: a numbered line that cannot start a list there is plain paragraph text.
function blockChunks(body, { strict, keepComments = false, proseNumbers = false }) {
  const chunks = [];
  let current = [];
  let html = false;
  let ticks = 0; // the backtick run left open in the current chunk
  const flush = () => {
    ticks = 0;
    if (current.length) chunks.push({ text: current.join('\n'), literal: html });
    current = [];
  };
  let fence = null; // { marker, base }
  let comment = false;
  let listColumn = 0; // content column of the open list item, 0 outside a list
  let paragraph = false; // the previous kept line can be continued by the next one
  let codeBlock = false;
  let quoteParagraph = false; // a quoted paragraph that an unmarked line would lazily continue
  let definition = false;
  let title = false; // strict: inside a definition's title, up to the next blank line
  let labelled = false; // an earlier line since the last blank one holds `]:`
  // A lone CR ends a line too.
  const lines = String(body).split(/\r\n|\r|\n/);
  for (const [index, line] of lines.entries()) {
    const blank = line.trim() === '';
    const indent = indentOf(line);
    if (comment) {
      const end = line.indexOf('-->');
      if (keepComments) current.push(line);
      if (end === -1) continue;
      comment = false;
      flush();
      if (!keepComments) chunks.push({ text: line.slice(end + 3), literal: true });
      continue;
    }
    if (fence) {
      // A fence inside a list item also ends with the item.
      if (blank || indent >= fence.base) {
        const close = line.match(FENCE_CLOSE_RE);
        if (close && close[2][0] === fence.marker[0] && close[2].length >= fence.marker.length
          && indent <= fence.base + 3) fence = null;
        continue;
      }
      fence = null;
    }
    if (blank) {
      flush();
      html = false;
      paragraph = false;
      quoteParagraph = false;
      definition = false;
      title = false;
      labelled = false;
      continue;
    }
    if (title) {
      if (HIDES_PAST_TITLE_RE.test(line) || DETAILS_RE.test(line)) chunks.doubtful = true;
      continue;
    }
    if (codeBlock) {
      if (indent >= listColumn + 4) continue;
      codeBlock = false;
    }
    const item = line.match(LIST_ITEM_RE);
    if (!item && !paragraph && indent < listColumn) listColumn = 0;
    if (!html && !paragraph && !quoteParagraph && indent >= listColumn + 4) {
      codeBlock = true;
      // Straight after a definition GitHub reads an indented line as text, so a tag in it counts.
      if (definition && DETAILS_RE.test(line)) chunks.doubtful = true;
      flush();
      continue;
    }
    // A number other than 1 does not interrupt a paragraph, whatever follows it on the line.
    const prose = paragraph && !html && item && (listColumn === 0 || indent >= listColumn)
      && /\d/.test(item[2]) && !/^1[.)]$/.test(item[2]);
    if (proseNumbers && prose) {
      current.push(line);
      continue;
    }
    if (strict) {
      // An open code span runs on past such a line.
      if (ticks && item && indent >= listColumn && /\d/.test(item[2]) && !/^1[.)]$/.test(item[2])) {
        chunks.doubtful = true;
      }
      // Such a line that reads as a quote, fence, HTML or comment opener is only text on GitHub.
      const rest = prose ? line.slice(item[0].length).replace(LIST_MARKERS_RE, '') : '';
      if (readsAsOpener(rest)) chunks.doubtful = true;
      if (ticks && EMPTY_ITEM_RE.test(line)) chunks.doubtful = true;
      if (paragraph && SHORT_UNDERLINE_RE.test(line)
        && DEFINITION_START_RE.test((lines[index + 1] || '').replace(LIST_MARKERS_RE, ''))) chunks.doubtful = true;
      // An unfinished definition may hide what follows, and GitHub ends a paragraph in more places
      // than this walk does (list items, their tables and HTML, earlier definitions).
      if (paragraph && !item && DEFINITION_START_RE.test(line.trimStart()) && !isNotDefinition(line)
        && (listColumn > 0 || html || labelled || !PLAIN_TEXT_RE.test(lines[index - 1]))) chunks.doubtful = true;
      const bare = line.replace(LIST_MARKERS_RE, '');
      if (bare.startsWith('[') && !PLAIN_DEFINITION_START_RE.test(line)
        && HIDING_DEFINITION_RE.test(paragraphFrom(lines, index, bare))) chunks.doubtful = true;
    }
    // Inside an HTML block `>` is literal text; only the strict reading drops it there.
    if (QUOTE_RE.test(line) && (strict || !html)) {
      flush();
      const content = line.replace(/^(?:[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*>)+[ \t]?/, '');
      quoteParagraph = content.trim() !== '' && !HEADING_RE.test(content) && !FENCE_OPEN_RE.test(content);
      paragraph = false;
      html = false;
      continue;
    }
    // Only a bullet or "1." interrupts a paragraph; any number continues an open list.
    const startsItem = Boolean(item) && indent <= listColumn + 3
      && (!paragraph || listColumn > 0 || !/\d/.test(item[2]) || /^1[.)]$/.test(item[2]));
    const heading = HEADING_RE.test(line);
    // A `===` line only underlines a heading: elsewhere, a lazy continuation included, it is text.
    const rule = BREAK_RE.test(line) && (paragraph || !/^ {0,3}=/.test(line));
    const opening = html ? null : line.match(FENCE_OPEN_RE);
    const fenceOpens = Boolean(opening) && indentOf(opening[1]) <= listColumn + 3;
    const htmlOpens = indent <= listColumn + 3
      && (HTML_BLOCK_RE.test(line) || (!paragraph && HTML_LONE_TAG_RE.test(line)));
    const interrupts = startsItem || heading || rule || fenceOpens || htmlOpens;
    if (quoteParagraph) {
      // A lazy continuation is part of the quote. The lenient reading keeps it.
      if (strict && !interrupts) continue;
      quoteParagraph = false;
    }
    if (startsItem) {
      flush();
      listColumn = item[0].replace(/\t/g, '    ').length;
    } else if ((heading || rule || fenceOpens) && indent < listColumn) {
      listColumn = 0;
    }
    if (fenceOpens) {
      flush();
      const column = opening[1].length;
      const inList = /\S/.test(opening[1]) || (listColumn > 0 && column >= listColumn);
      fence = { marker: opening[2], base: inList ? (/\S/.test(opening[1]) ? column : listColumn) : 0 };
      paragraph = false;
      continue;
    }
    if (htmlOpens && !html) {
      flush();
      html = true;
    }
    if (/^ {0,3}(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*<!--/.test(line)) {
      // A comment at the start of a line is an HTML block too.
      flush();
      paragraph = false;
      if (line.indexOf('-->', line.indexOf('<!--') + 2) === -1) {
        if (keepComments) current.push(line);
        comment = true;
      } else {
        chunks.push({ text: line, literal: true });
      }
      continue;
    }
    if (FOOTNOTE_DEFINITION_RE.test(line) && strict) {
      // An unreferenced footnote is not rendered at all, and where it ends is hard to tell
      // (lazy lines, indented paragraphs), so nothing from here on counts.
      break;
    }
    if (!paragraph && LINK_DEFINITION_RE.test(line)) {
      definition = true;
      continue;
    }
    if (strict && !paragraph && OPEN_DEFINITION_RE.test(line) && !isNotDefinition(line)) {
      title = true;
      if (DETAILS_RE.test(line)) chunks.doubtful = true;
      continue;
    }
    if (definition) {
      // A title, or footnote text, can carry on over the following lines.
      if (strict && /^[ \t]*["'(]/.test(line)) {
        title = true;
        if (DETAILS_RE.test(line)) chunks.doubtful = true;
        continue;
      }
      if (strict && indent >= 4) {
        if (DETAILS_RE.test(line)) chunks.doubtful = true;
        continue;
      }
      definition = false;
    }
    if (heading || rule) {
      flush();
      current.push(line);
      flush();
      paragraph = false;
      continue;
    }
    current.push(line);
    ticks = openBackticks(line, ticks);
    labelled = labelled || line.includes(']:');
    paragraph = true;
  }
  flush();
  return chunks;
}

const COMMENT_RE = /<!--(?:>|->|[\s\S]*?-->)/y;

// Inline code spans and HTML comments, left to right: whichever starts first wins, as on GitHub.
// code(content) returns what to keep of a code span. unclosedHides: an unclosed `<!--` hides the
// rest of the body (else it is literal text).
function scanInline(chunks, { code, keepComments = false, unclosedHides = false }) {
  const out = [];
  for (const { text: chunk, literal } of chunks) {
    let text = '';
    let i = 0;
    while (i < chunk.length) {
      const ch = chunk[i];
      if (!literal && ch === '\\' && /[!-\/:-@[-`{-~]/.test(chunk[i + 1] || '')) {
        text += chunk.slice(i, i + 2);
        i += 2;
      } else if (!literal && ch === '`') {
        let n = 1;
        while (chunk[i + n] === '`') n++;
        // Closed only by a run of exactly the same length, within the same chunk.
        const runs = /`+/g;
        runs.lastIndex = i + n;
        let close = runs.exec(chunk);
        while (close && close[0].length !== n) close = runs.exec(chunk);
        if (close) {
          text += code(chunk.slice(i + n, close.index));
          i = close.index + n;
        } else {
          text += chunk.slice(i, i + n);
          i += n;
        }
      } else if (ch === '<') {
        COMMENT_RE.lastIndex = i;
        const comment = COMMENT_RE.exec(chunk);
        if (comment) {
          if (keepComments) text += comment[0];
          i = COMMENT_RE.lastIndex;
        } else if (chunk.startsWith('<!--', i) && unclosedHides) {
          out.push(text);
          return out.join('\n\n');
        } else {
          AUTOLINK_RE.lastIndex = i;
          TAG_RE.lastIndex = i;
          const tag = AUTOLINK_RE.exec(chunk) || TAG_RE.exec(chunk);
          text += tag ? tag[0] : ch;
          i += tag ? tag[0].length : 1;
        }
      } else {
        text += ch;
        i++;
      }
    }
    out.push(text);
  }
  return out.join('\n\n');
}

// Stands for removed code or an image, so that what is left of its line is not a gate line alone.
const PLACEHOLDER = '\uFFFC';
const dropCode = () => PLACEHOLDER;

// Drop quoted lines, code blocks and inline code spans (keeping HTML comments, for the markers),
// so a reply that quotes or shows an old marker does not count as a new verdict.
function stripQuotedAndFenced(body) {
  return scanInline(blockChunks(body, { strict: false, keepComments: true }), { code: dropCode, keepComments: true });
}

const reduceLinks = (text) => text
  .replace(/!\[[^\]]*\]\([^)]*\)/g, PLACEHOLDER)
  .replace(/!\[[^\]]*\]\[[^\]]*\]/g, PLACEHOLDER)
  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1');

// Emphasis, strike-through and backslashes do not change what a reader reads.
const plain = (text) => decodeEntities(text).replace(/[*_~\\]/g, '');

// The lenient reading, for lines that can only turn the gate red. A code span is unwrapped
// (a backticked SHA or word is still read), unless it quotes a whole gate phrase on one line;
// one with a line break or `|` in it may be two table cells, so it is unwrapped too.
function withdrawalText(body) {
  if (typeof body !== 'string' || body.length === 0) return '';
  const code = (content) => {
    const inner = plain(content);
    const quotes = !/[\n|]/.test(content) && (inner.match(CHANGES_RE) || LOOSE_CLAUDE_STARTED_RE.test(inner));
    return quotes ? PLACEHOLDER : content;
  };
  // Also read with numbered lines mid-paragraph as text, not as the quote or fence they look like.
  const texts = new Set([false, true]
    .map((proseNumbers) => scanInline(blockChunks(body, { strict: false, proseNumbers }), { code })));
  // Read as written, with links reduced, and with tags removed too, so that a reduction which
  // takes too much cannot lose a line. Each block reading is reduced on its own, to stay quick.
  const readings = [...texts].flatMap((text) => [text, reduceLinks(text),
    reduceLinks(text.replace(/<\/?[a-z][^<>]*>/gi, ''))]);
  return readings.map(plain).join('\n\n');
}

// Raw HTML that renders no hidden text: no attributes (except href on <a>, open on <details>).
// Anything else (hidden, aria-hidden, style, <style>, <script>, <textarea>, <template>, <img>,
// unknown or unterminated tags) makes the whole body unrenderable: fail closed, no verdict.
const SAFE_TAGS = new Set(['details', 'summary', 'br', 'hr', 'b', 'i', 'strong', 'em', 'code', 'kbd', 'sub', 'sup',
  'p', 'div', 'span', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'a',
  'table', 'thead', 'tbody', 'tr', 'th', 'td']);
const SAFE_ATTRS = { a: new Set(['href']), details: new Set(['open']) };
const AUTOLINK_RE = /<[a-z][a-z0-9+.-]{1,31}:[^\s<>]*>/iy;
const TAG_RE = /<(\/?)([a-z][a-z0-9]*)((?:\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/iy;
const ATTR_RE = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?/g;

// A closing tag is only trusted on a line that starts with a details or summary tag: elsewhere (a
// table cell, say) GitHub may ignore it.
const DETAILS_LINE_RE = /^ {0,3}<\/?(?:details|summary)(?![a-z0-9])/i;

// Remove safe tags and autolinks (keeping their text). Returns null when any other tag-like
// construct appears. Every line inside a <details> not certainly closed, a collapsed one, is
// marked so that it cannot be a gate line.
function stripSafeHtml(text) {
  let out = '';
  let i = 0;
  let depth = 0;
  let table = false; // raw table tags: a closing tag inside a cell closes nothing outside it
  const keep = (part) => {
    out += depth ? part.replace(/[\n\u2028\u2029]/g, `$&${PLACEHOLDER}`) : part;
  };
  while (i < text.length) {
    const lt = text.indexOf('<', i);
    if (lt === -1) { keep(text.slice(i)); break; }
    keep(text.slice(i, lt));
    if (!/[a-z\/!?]/i.test(text[lt + 1] || '')) { out += '<'; i = lt + 1; continue; }
    AUTOLINK_RE.lastIndex = lt;
    if (AUTOLINK_RE.test(text)) { i = AUTOLINK_RE.lastIndex; continue; }
    TAG_RE.lastIndex = lt;
    const m = TAG_RE.exec(text);
    if (!m) return null;
    const name = m[2].toLowerCase();
    if (!SAFE_TAGS.has(name)) return null;
    const allowed = SAFE_ATTRS[name] || new Set();
    for (const a of m[3].matchAll(ATTR_RE)) {
      if (m[1] || !allowed.has(a[1].toLowerCase())) return null;
    }
    if (['table', 'td', 'th'].includes(name)) table = true;
    if (name === 'details') {
      if (!m[1]) {
        depth++;
        out += PLACEHOLDER;
      } else if (depth && !table && DETAILS_LINE_RE.test(text.slice(text.lastIndexOf('\n', lt) + 1, lt + 10))) {
        depth--;
      }
    }
    i = TAG_RE.lastIndex;
  }
  return out;
}

// A link or image simple enough for reduceLinks: no nested brackets, a destination without
// spaces (one level of parentheses) and a title on one line without quotes or parentheses.
// No backslash in either: an escaped quote or `)` does not end them, so the match would stop early.
const SIMPLE_LINK_RE = /\[[^[\]]*\]\((?:[^()\s"'<>\\]|\([^()\s\\]*\))*(?:[ \t]+(?:"[^"()\n\\]*"|'[^'()\n\\]*'))?[ \t]*\)/g;

// The strict reading: what a reader of the PR page certainly sees. No HTML comments (an unclosed
// `<!--` hides the rest of the body), no raw HTML beyond SAFE_TAGS (else unsafe: no text at
// all), no link reference definitions, image syntax removed and links reduced to their text,
// and none of the quoted / code forms above. Any other `](` may hide text in a title, so such a
// body has no verdict either. Returns { text, unsafe, html } (html: unsafe because of raw HTML).
function renderParts(body) {
  if (typeof body !== 'string' || body.length === 0) return { text: '', unsafe: false };
  const chunks = blockChunks(body, { strict: true });
  const safe = stripSafeHtml(scanInline(chunks, { code: dropCode, unclosedHides: true }));
  if (safe === null) return { text: '', unsafe: true, html: true };
  if (chunks.doubtful || safe.replace(SIMPLE_LINK_RE, '').includes('](')) return { text: '', unsafe: true, html: false };
  return { text: reduceLinks(safe), unsafe: false };
}

const renderedText = (body) => renderParts(body).text;

const NAMED_ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ensp: ' ', emsp: ' ', thinsp: ' ' };
function decodeEntities(text) {
  return text.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,8}));/g, (all, dec, hex, name) => {
    if (name) return NAMED_ENTITIES[name.toLowerCase()] ?? ' ';
    const cp = dec ? Number(dec) : parseInt(hex, 16);
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ' ';
  });
}

// Does the rendered text, besides the verdict phrase, look like a review rather than a stamp?
function substantiveLength(rendered) {
  const text = decodeEntities(rendered.replace(ACCEPT_RE, '').replace(CHANGES_RE, '').replace(NO_FINDINGS_RE, '')
    .replace(CLAUDE_STARTED_RE, '').replace(CLAUDE_COMPLETE_RE, ''))
    .replace(/https?:\/\/\S+/gi, ' ');
  const words = text.match(/[\p{L}\p{N}]+/gu) || [];
  const distinct = new Set(words.filter((w) => /^\p{L}{3,}$/u.test(w)).map((w) => w.toLowerCase()));
  return distinct.size >= MIN_REVIEW_WORDS ? words.join('').length : 0;
}

function parseMarkers(body) {
  if (typeof body !== 'string' || body.length === 0) return [];
  const out = [];
  for (const m of stripQuotedAndFenced(body).matchAll(MARKER_RE)) {
    out.push({ verdict: m[1].toLowerCase(), sha: m[2].toLowerCase() });
  }
  return out;
}

const isTrusted = (association) => TRUSTED_ASSOCIATIONS.has(String(association || '').toUpperCase());

// entries: [{ at, association, body, kind?: 'comment'|'review', state?, commitId? }] (see
// commentEntries / reviewEntries). Returns what the trusted entries establish, per SHA:
//   bySha        Map sha -> { verdict: 'acceptable' | 'changes-requested', fromReview, noFindings }
//                (latest wins; noFindings: that same body says "No findings on head <sha>")
//   hiddenOnly   shas that only have a hidden `acceptable` marker somewhere (never a verdict)
//   thin         shas with a visible "Acceptable to merge on head" whose body lacks review text
//   bareApprove  head shas of APPROVED reviews that carry no visible acceptable verdict
function analyze(entries) {
  // Positions (in conversation order) of the latest Claude start and completion, -1 when none.
  const claude = { startedAt: -1, completedAt: -1 };
  const trusted = (entries || [])
    .filter((e) => isTrusted(e.association))
    .map((e, i) => ({ ...e, i, t: Date.parse(e.at) || 0 }))
    .sort((a, b) => a.t - b.t || a.i - b.i);
  const bySha = new Map();
  const hiddenOnly = new Set();
  const thin = new Set();
  const bareApprove = new Set();
  const unsafe = new Set();
  for (const [order, e] of trusted.entries()) {
    const body = typeof e.body === 'string' ? e.body : '';
    const found = new Map();
    // changes-requested beats acceptable for the same SHA inside one body.
    const note = (sha, verdict) => {
      if (found.get(sha) !== 'changes-requested') found.set(sha, verdict);
    };
    for (const m of parseMarkers(body)) {
      if (m.verdict === 'changes-requested') note(m.sha, 'changes-requested');
      else hiddenOnly.add(m.sha);
    }
    const { text: rendered, unsafe: unrenderable, html } = renderParts(body);
    // Withdrawals and review starts are read leniently (fail safe).
    const lenient = withdrawalText(body);
    for (const m of lenient.matchAll(CHANGES_RE)) note(m[1].toLowerCase(), 'changes-requested');
    if (lenient.match(CLAUDE_STARTED_RE)) claude.startedAt = order;
    if (unrenderable) {
      // Never a verdict. With raw HTML the structure is unknown: a withdrawal counts even quoted.
      const loose = plain(body.replace(/<!--(?:>|->|[\s\S]*?(?:-->|$))/g, ''));
      for (const m of loose.matchAll(LOOSE_ACCEPT_RE)) unsafe.add(m[1].toLowerCase());
      if (html) {
        for (const m of loose.matchAll(CHANGES_RE)) note(m[1].toLowerCase(), 'changes-requested');
        if (LOOSE_CLAUDE_STARTED_RE.test(loose)) claude.startedAt = order;
      }
    }
    // A body with both lines is a finished round: the completion is read at the same position.
    if (rendered.match(CLAUDE_COMPLETE_RE)) claude.completedAt = order;
    const substantive = substantiveLength(rendered) >= MIN_REVIEW_CHARS;
    for (const m of rendered.matchAll(ACCEPT_RE)) {
      if (substantive) note(m[1].toLowerCase(), 'acceptable');
      else thin.add(m[1].toLowerCase());
    }
    if (e.kind === 'review' && e.commitId) {
      const commit = String(e.commitId).toLowerCase();
      const state = String(e.state || '').toUpperCase();
      if (state === 'CHANGES_REQUESTED') note(commit, 'changes-requested');
      else if (state === 'APPROVED' && found.get(commit) !== 'acceptable') bareApprove.add(commit);
    }
    const noFindings = new Set([...rendered.matchAll(NO_FINDINGS_RE)].map((m) => m[1].toLowerCase()));
    for (const [sha, verdict] of found) {
      bySha.set(sha, { verdict, fromReview: e.kind === 'review', noFindings: noFindings.has(sha), order });
    }
  }
  return { bySha, hiddenOnly, thin, bareApprove, unsafe, claude };
}

// Latest trusted verdict for headSha: { verdict: 'acceptable' | 'changes-requested' | null,
// fromReview, staleMarker (a trusted verdict or marker names another SHA), hiddenOnly, thin,
// bareApprove } — the last three explain a null verdict.
function latestVerdict(entries, headSha) {
  const sha = String(headSha || '').toLowerCase();
  const a = analyze(entries);
  const hit = a.bySha.get(sha);
  const others = [...a.bySha.keys(), ...a.hiddenOnly, ...a.thin, ...a.unsafe].some((s) => s !== sha);
  return {
    verdict: hit ? hit.verdict : null,
    fromReview: hit ? hit.fromReview : false,
    noFindings: hit ? hit.noFindings : false,
    order: hit ? hit.order : -1,
    claude: a.claude,
    staleMarker: others,
    hiddenOnly: a.hiddenOnly.has(sha),
    thin: a.thin.has(sha),
    unsafe: a.unsafe.has(sha),
    bareApprove: a.bareApprove.has(sha),
  };
}

// Latest trusted verdict per SHA, as a Map sha -> verdict string (used by the carry walk).
function latestVerdictsBySha(entries) {
  const out = new Map();
  for (const [sha, v] of analyze(entries).bySha) out.set(sha, v.verdict);
  return out;
}

function truncate(s) {
  return s.length <= MAX_DESCRIPTION ? s : `${s.slice(0, MAX_DESCRIPTION - 1)}…`;
}

const headVerdict = ({ entries, headSha }) => latestVerdict(entries, headSha);

// Applied only to a result that would otherwise pass. threads: see readThreads; absent or
// unreadable fails closed.
function threadGate(result, { threads, noFindings, short }) {
  if (result.state !== 'success') return result;
  const fail = (description) => ({ state: 'failure', description: truncate(description) });
  if (!threads || threads.error) return fail(`Could not read review threads for ${short} (API error); re-run`);
  if (threads.truncated) return fail(`Too many review threads to check on ${short}`);
  const many = (n) => `${n} review thread${n === 1 ? '' : 's'}`;
  if (threads.unanswered > 0) return fail(`${many(threads.unanswered)} ${threads.unanswered === 1 ? 'has' : 'have'} no reply`);
  if (threads.unresolved > 0) return fail(`${many(threads.unresolved)} ${threads.unresolved === 1 ? 'is' : 'are'} not resolved`);
  if (threads.total === 0 && !noFindings) {
    return fail(`No review threads on ${short}: the verdict needs its own line "No findings on head <full sha>"`);
  }
  return result;
}

// Applied only to a result that would otherwise pass. Without Claude lines it changes nothing.
function claudeGate(result, { claude, verdictOrder, short }) {
  if (result.state !== 'success') return result;
  const fail = (description) => ({ state: 'failure', description: truncate(description) });
  if (claude.startedAt > claude.completedAt) {
    return fail(`Claude review in progress: awaiting "Claude review complete on head <sha>" (${short})`);
  }
  if (claude.completedAt > verdictOrder) {
    return fail(`Verdict for ${short} predates the Claude review; post a new one`);
  }
  return result;
}

// Counts over every review thread of the PR, or { error } / { truncated } when that is unknown.
async function readThreads({ github, owner, repo, number, core }) {
  const query = `query($owner: String!, $repo: String!, $number: Int!, $cursor: String) {
    repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
      reviewThreads(first: ${THREADS_PER_PAGE}, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { isResolved comments(first: ${THREADS_PER_PAGE}) { nodes { authorAssociation } } }
      } } } }`;
  const counts = { total: 0, unanswered: 0, unresolved: 0 };
  let cursor = null;
  try {
    for (let page = 0; page < MAX_THREAD_PAGES; page++) {
      const data = await github.graphql(query, { owner, repo, number, cursor });
      const connection = data.repository.pullRequest.reviewThreads;
      for (const thread of connection.nodes) {
        counts.total++;
        // The first comment opens the thread; only a later one from a trusted account is a reply.
        if (!thread.comments.nodes.slice(1).some((c) => isTrusted(c.authorAssociation))) counts.unanswered++;
        if (thread.isResolved !== true) counts.unresolved++;
      }
      if (!connection.pageInfo.hasNextPage) return counts;
      cursor = connection.pageInfo.endCursor;
    }
    return { truncated: true };
  } catch (err) {
    core.info(`Could not read review threads: ${err.message || err}`);
    return { error: true };
  }
}

// Pure decision. labels: string[]; pushed: true when this run is for a new push.
// carry: result of the merge-from-base chain walk (see resolveCarry), or null when not attempted.
function evaluate({ labels, headSha, entries, pushed, carry, threads }) {
  const short = String(headSha || '').slice(0, 7);
  // The verdict that counts is the head's own, or the anchor's when it is carried.
  const verdictSha = carry && carry.ok ? carry.anchor : headSha;
  const { noFindings, order, claude } = latestVerdict(entries, verdictSha);
  const verdict = claudeGate(evaluateVerdict({ labels, headSha, entries, pushed, carry }), { claude, verdictOrder: order, short });
  return threadGate(verdict, { threads, noFindings, short });
}

function evaluateVerdict({ labels, headSha, entries, pushed, carry }) {
  const short = String(headSha || '').slice(0, 7);
  const hasLabel = (labels || []).includes(LABEL);
  if (carry && carry.ok) {
    const anchor = String(carry.anchor || '').slice(0, 7);
    const n = (carry.hops || []).length;
    if (hasLabel) {
      return {
        state: 'success',
        description: truncate(`Carried acceptable from ${anchor} across ${n} merge-from-base commit${n === 1 ? '' : 's'}`),
      };
    }
    return { state: 'failure', description: truncate(`${short} carries acceptable from ${anchor} but label ${LABEL} is missing`) };
  }
  if (carry && carry.apiError) {
    return { state: 'failure', description: truncate(`Could not verify merge-from-base carry for ${short} (API error); re-run`) };
  }
  if (pushed) {
    if (carry && carry.reason) {
      return {
        state: 'failure',
        description: truncate(`New commits (${short}) not carried: ${carry.reason}; reviewer must re-review and re-add ${LABEL}`),
      };
    }
    return {
      state: 'failure',
      description: truncate(`New commits (${short}): review needed; reviewer must post a visible acceptable review for this SHA and re-add ${LABEL}`),
    };
  }
  const v = headVerdict({ entries, headSha });
  if (v.verdict === 'acceptable' && hasLabel) {
    return {
      state: 'success',
      description: truncate(v.fromReview ? `Reviewer approved ${short} (visible review)` : `Visible review: acceptable to merge on ${short}`),
    };
  }
  if (v.verdict === 'changes-requested') {
    return { state: 'failure', description: truncate(`Reviewer requested changes on ${short}`) };
  }
  if (v.verdict === 'acceptable') {
    return { state: 'failure', description: truncate(`${short} marked acceptable but label ${LABEL} is missing`) };
  }
  if (v.unsafe) {
    return {
      state: 'failure',
      description: truncate(`Review for ${short} uses hidden or unsupported HTML or links; post plain markdown with the verdict on its own line`),
    };
  }
  if (v.thin) {
    return {
      state: 'failure',
      description: truncate(`Acceptable comment for ${short} has no review text (need ${MIN_REVIEW_CHARS}+ letters/digits): say what was reviewed`),
    };
  }
  if (v.hiddenOnly) {
    return {
      state: 'failure',
      description: truncate(`Hidden marker for ${short} is not enough: post a visible "Acceptable to merge on head <full sha>" review comment`),
    };
  }
  if (v.bareApprove) {
    return {
      state: 'failure',
      description: truncate(`Approve on ${short} has no visible "Acceptable to merge on head <full sha>" review text`),
    };
  }
  if (v.staleMarker) {
    return { state: 'failure', description: truncate(`Review verdict is for an older commit; ${short} not reviewed yet`) };
  }
  return {
    state: 'failure',
    description: truncate(`Awaiting review-implement-pr: no visible "Acceptable to merge on head" review for ${short}${hasLabel ? '' : ` and no ${LABEL} label`}`),
  };
}

// Issue comments; ordered by created_at (an edit changes content, not conversation order).
function commentEntries(comments) {
  return (comments || []).map((c) => ({
    kind: 'comment', at: c.created_at, association: c.author_association, body: c.body,
  }));
}

// PR reviews, ordered by submitted_at. Dismissed / pending reviews are dropped entirely
// (a dismissal withdraws the review). A review's body counts like a comment body; its state
// can only withdraw (CHANGES_REQUESTED on that commit), never clear the gate by itself.
function reviewEntries(reviews) {
  return (reviews || [])
    .filter((r) => {
      const state = String(r.state || '').toUpperCase();
      return state === 'APPROVED' || state === 'CHANGES_REQUESTED' || state === 'COMMENTED';
    })
    .map((r) => ({
      kind: 'review', at: r.submitted_at, association: r.author_association, body: r.body,
      state: r.state, commitId: r.commit_id,
    }));
}

// Remove the label on a new push, or whenever it is present without an acceptable verdict
// for the current head SHA. State-based, so a push run replaced in the concurrency queue
// self-heals. A carried acceptance keeps the label; so does an unverifiable carry (API
// error), which fails the status instead so a re-run can heal it.
function shouldRemoveLabel({ labels, headSha, entries, pushed, carry }) {
  if (!(labels || []).includes(LABEL)) return false;
  if (carry && (carry.ok || carry.apiError)) return false;
  if (pushed) return true;
  return headVerdict({ entries, headSha }).verdict !== 'acceptable';
}

// Walk merge-from-base hops from the head to the nearest commit with a trusted verdict.
// Only attempted when the head has no verdict of its own and the label is present (without
// the label there is nothing to carry). Resolves the walk result, or null when not attempted.
async function resolveCarry({ github, owner, repo, baseRef, headSha, labels, entries, walk = walkMergeOnlyChain }) {
  if (!(labels || []).includes(LABEL)) return null;
  if (headVerdict({ entries, headSha }).verdict !== null) return null;
  const bySha = latestVerdictsBySha(entries);
  const classify = (sha) => {
    const v = bySha.get(String(sha).toLowerCase());
    if (v === 'acceptable') return 'stop';
    if (v === 'changes-requested') return 'block';
    return null;
  };
  return walk({ github, owner, repo, baseRef, headSha, classify, allowOwnDiff: true });
}

function prNumberFromContext(context) {
  const p = context.payload || {};
  if (context.eventName === 'issue_comment') {
    return p.issue && p.issue.pull_request ? p.issue.number : null;
  }
  if (context.eventName === 'pull_request_target' || context.eventName === 'pull_request_review') {
    return p.pull_request ? p.pull_request.number : null;
  }
  return null;
}

/**
 * @param {object} opts
 * @param {number} [opts.pullNumber] — override PR number (e.g. update-open-prs republish)
 * @param {boolean} [opts.pushed] — override synchronize semantics (merge-from-base tip update)
 * @param {boolean} [opts.onlyIfChanged] — post no status when the current one already says the same
 */
async function run({ github, context, core, walk, pullNumber, pushed: pushedOverride, onlyIfChanged }) {
  const number = pullNumber ?? prNumberFromContext(context);
  if (!number) {
    core.info('Not a pull request event; nothing to do.');
    return null;
  }
  const { owner, repo } = context.repo;
  const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: number });
  if (pr.state !== 'open') {
    core.info(`PR #${number} is ${pr.state}; status left unchanged.`);
    return null;
  }
  const headSha = pr.head.sha;
  const newPush = typeof pushedOverride === 'boolean'
    ? pushedOverride
    : (context.eventName === 'pull_request_target' && context.payload.action === 'synchronize');
  let labels = (pr.labels || []).map((l) => l.name);

  const serverUrl = process.env.GITHUB_SERVER_URL || 'https://github.com';
  const targetUrl = context.runId
    ? `${serverUrl}/${owner}/${repo}/actions/runs/${context.runId}`
    : pr.html_url;
  const publish = async (result) => {
    if (!onlyIfChanged || !(await statusIs({ github, owner, repo, sha: headSha, result }))) {
      await github.rest.repos.createCommitStatus({
        owner, repo, sha: headSha, state: result.state, context: STATUS_CONTEXT,
        description: result.description, target_url: targetUrl,
      });
    }
    core.info(`review-gate ${result.state} on ${headSha}: ${result.description}`);
    if (core.summary) {
      await core.summary
        .addRaw(`review-gate **${result.state}** on PR #${number} @ \`${headSha}\`: ${result.description}\n`)
        .write();
    }
    if (result.state !== 'success' && typeof core.setFailed === 'function') {
      core.setFailed(result.description);
    }
    return { headSha, ...result };
  };

  let comments;
  let reviews;
  try {
    comments = await github.paginate(github.rest.issues.listComments, {
      owner, repo, issue_number: number, per_page: 100,
    });
    reviews = await github.paginate(github.rest.pulls.listReviews, {
      owner, repo, pull_number: number, per_page: 100,
    });
  } catch (err) {
    core.info(`Could not read comments or reviews: ${err.message || err}`);
    return publish({
      state: 'failure',
      description: truncate(`Could not read PR comments or reviews for ${headSha.slice(0, 7)} (API error); re-run`),
    });
  }
  const entries = [...commentEntries(comments), ...reviewEntries(reviews)];

  // A verdict names one SHA, so a head that has its own is not unreviewed: a re-run or late run of
  // a synchronize event must not discard it.
  // Review path: a visible acceptable verdict posted as a PR review auto-adds the label.
  const head = headVerdict({ entries, headSha });
  const pushed = newPush && head.verdict === null;
  if (!pushed && head.verdict === 'acceptable' && head.fromReview && !labels.includes(LABEL)) {
    try {
      await github.rest.issues.addLabels({ owner, repo, issue_number: number, labels: [LABEL] });
      labels = [...labels, LABEL];
      core.info(`Added ${LABEL}: trusted visible acceptable review for ${headSha}.`);
    } catch (err) {
      const reason = err.message || String(err);
      const msg = `Failed to add ${LABEL} (${err.status || 'error'}): ${reason}. Publishing review-gate status anyway.`;
      if (typeof core.warning === 'function') core.warning(msg);
      else core.info(msg);
    }
  }

  const carry = await resolveCarry({
    github, owner, repo, baseRef: pr.base && pr.base.ref, headSha, labels, entries, walk,
  });
  if (carry) {
    core.info(carry.ok
      ? `Carry: ${headSha} is ${carry.hops.length} merge-from-base commit(s) above acceptable ${carry.anchor}.`
      : `Carry: not carried (${carry.reason}).`);
  }

  let removalFailed = false;
  if (shouldRemoveLabel({ labels, headSha, entries, pushed, carry })) {
    try {
      await github.rest.issues.removeLabel({ owner, repo, issue_number: number, name: LABEL });
      core.info(`Removed ${LABEL}: ${pushed ? 'new push' : 'no acceptable verdict'} for ${headSha}.`);
      labels = labels.filter((l) => l !== LABEL);
    } catch (err) {
      if (err.status === 404) {
        labels = labels.filter((l) => l !== LABEL);
      } else {
        removalFailed = true;
        const reason = err.message || String(err);
        const msg = `Failed to remove ${LABEL} (${err.status || 'error'}): ${reason}. Publishing review-gate status anyway.`;
        if (typeof core.warning === 'function') core.warning(msg);
        else core.info(msg);
      }
    }
  }

  const threads = await readThreads({ github, owner, repo, number, core });
  let result = evaluate({ labels, headSha, entries, pushed, carry, threads });
  // A failed removal must never pass the gate: the label is still stale, or the
  // verdict is missing. evaluate() already fails in those cases; this is a guard.
  if (removalFailed && result.state === 'success') {
    result = {
      state: 'failure',
      description: truncate(`Failed to remove stale ${LABEL}; ${String(headSha || '').slice(0, 7)} not cleared`),
    };
  }
  return publish(result);
}

// True only when the newest review-gate status on the commit already says exactly this.
async function statusIs({ github, owner, repo, sha, result }) {
  try {
    const { data } = await github.rest.repos.listCommitStatusesForRef({ owner, repo, ref: sha, per_page: 100 });
    const current = data.find((s) => s.context === STATUS_CONTEXT);
    return Boolean(current) && current.state === result.state && current.description === result.description;
  } catch {
    return false;
  }
}

// Scheduled re-evaluation of every open PR (thread resolution raises no event). A red PR does not
// fail the job; a PR that could not be evaluated does, after the others are done.
async function sweep({ github, context, core, walk }) {
  const { owner, repo } = context.repo;
  const pulls = await github.paginate(github.rest.pulls.list, { owner, repo, state: 'open', per_page: 100 });
  const quiet = { info: (message) => core.info(message) };
  const broken = [];
  for (const { number, head } of pulls) {
    try {
      await run({ github, context, core: quiet, walk, pullNumber: number, pushed: false, onlyIfChanged: true });
    } catch (err) {
      broken.push(`#${number}: ${err.message || err}`);
      // Do not leave an earlier green status standing for a PR whose state is unknown.
      // Posted once: GitHub allows 1000 statuses per commit and context.
      const result = { state: 'failure', description: 'Scheduled re-check could not evaluate this PR; see the Review gate runs' };
      try {
        if (!(await statusIs({ github, owner, repo, sha: head.sha, result }))) {
          await github.rest.repos.createCommitStatus({ owner, repo, sha: head.sha, context: STATUS_CONTEXT, ...result });
        }
      } catch (statusError) {
        core.info(`#${number}: could not publish a failure status: ${statusError.message || statusError}`);
      }
    }
  }
  if (broken.length > 0) core.setFailed(`review-gate sweep could not evaluate ${broken.join('; ')}`);
}

module.exports = {
  LABEL, STATUS_CONTEXT, MARKER_RE, ACCEPT_RE, CHANGES_RE, MIN_REVIEW_CHARS, MIN_REVIEW_WORDS,
  stripQuotedAndFenced, renderedText, parseMarkers, analyze, latestVerdict, latestVerdictsBySha,
  headVerdict, evaluate, commentEntries, reviewEntries, shouldRemoveLabel, resolveCarry,
  prNumberFromContext, run, sweep, threadGate, readThreads, NO_FINDINGS_RE, MAX_THREAD_PAGES,
  claudeGate, CLAUDE_STARTED_RE, CLAUDE_COMPLETE_RE,
};
