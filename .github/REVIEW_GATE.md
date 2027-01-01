# Review gate

`.github/workflows/review-gate.yml` publishes the commit status `review-gate` on a pull request's head SHA. It stays red until a reviewer says, in visible text, that the current head is acceptable. The script `.github/scripts/review-gate.cjs` is the authority; this page describes what it does.

The gate does not look at CI. All other checks must pass separately, and the reviewer should not post a verdict while any of them is pending or red.

The gate is a process interlock, not a security boundary. Verdicts count from any `OWNER`, `MEMBER` or `COLLABORATOR` account, and anyone with write access can add the label or post a status. By convention only the reviewer posts the verdict and adds the label; the implementor does neither.

## To turn the gate green

1. **Post the visible verdict** as a PR comment or as the body of a PR review. It needs this line, on its own, with the full 40-character head SHA:

   ```text
   Acceptable to merge on head <full head sha>
   ```

   The same body needs real review text: at least 200 letters and digits (spaces and punctuation do not count) and 25 distinct words of three or more letters, not counting the verdict line and the other gate lines. Say what was reviewed, what was found and how it ended. URLs do not count.

2. **Add the label** `review-acceptable`. A verdict posted in a PR review adds it on the next run of the workflow. After a verdict posted as a comment, add it yourself: `gh pr edit <n> --add-label review-acceptable`. Post the verdict first, because a run removes a label that has no acceptable verdict behind it.

3. **Answer and resolve every review thread**, outdated ones included. Each thread needs a later comment from a trusted account and must be resolved. If the PR has no review threads, the verdict body must also carry this line on its own:

   ```text
   No findings on head <full head sha>
   ```

## What counts as visible text

Write the gate lines as plain Markdown. A heading, list marker or emphasis before the line and a full stop after it are fine, and the line may be indented by up to three spaces. A sentence around it, such as "NOT acceptable to merge on head ...", is not a verdict.

For a line that can turn the gate green, the script ignores HTML comments (an unclosed one hides the rest of the body), quoted lines and any line that continues a quote without a blank line between, code blocks and inline code, link-reference definitions, images and link destinations, and everything from a footnote definition onwards. So do not put a gate line in backticks or a quote, and leave a blank line after a quote.

A line with inline code or an image on it is not a gate line. A body with a link more complex than `[text](url "title")` (nested brackets, a title with parentheses or a line break, or a backslash in the URL or title) has no verdict. The same goes for a body where a link-reference title runs on to the next line in a list item (or under a two-line label), or where a line numbered other than 1 follows an unclosed backtick in the same paragraph.

So does a body with any of these, which the script cannot read with certainty:

- a line numbered other than 1, straight after paragraph text, that then (after any further list markers) opens a quote, a code fence or an angle bracket (put a blank line before the list). Inline triple backticks and autolinks are fine;
- an empty `*`, `+` or numbered item after an unclosed backtick;
- a `-` or `--` heading underline with a link-reference definition on the next line;
- a line that starts like an unfinished link-reference definition and follows, without a blank line, a list item, raw HTML, another `[...]:` line, or any line not starting with a letter;
- a `<details>` tag in or after an unfinished link-reference definition title;
- an unfinished link-reference title followed, before the next blank line, by a code fence, an angle bracket or a footnote.

A gate line inside `<details>` is collapsed and does not count. Close the block with `</details>` at the start of a line (or on the line that opens it) before the gate lines. A closing tag anywhere else, or after raw table tags, is not trusted.

A body with raw HTML beyond a small allow-list has no verdict at all. Put any other angle-bracket text, such as generics or placeholders, in backticks.

A hidden `<!-- review-gate: acceptable sha=... -->` marker never passes the gate, and neither does an Approve review without the visible line.

## Withdrawing a verdict

Any of these turns that head red. The latest trusted verdict per SHA wins, and changes-requested beats acceptable inside one body.

- A **Request changes** review on the head.
- The visible line `Changes requested on head <full sha>`.
- The hidden marker `<!-- review-gate: changes-requested sha=<full sha> -->`.

Withdrawals and `Claude review started` are read more leniently, so that doubt keeps the gate red. Emphasis, a backticked SHA or word, a `[P1]:` prefix and a quote continued without `>` do not hide them. A quoted line, a code block, a hidden comment or a whole gate phrase in backticks still does not count.

A dismissed review is ignored.

## After a new push

A new commit removes `review-acceptable` and needs a new review, a new verdict and the label again. A re-run or late run of the push event keeps a verdict already given for that head.

The exception is a head made only of merge-from-base commits on top of an accepted SHA. The acceptance and the label then carry over, with no new verdict. The walk follows first parents for at most 10 hops. A rebase, a feature commit, a merge that changes more than the base did, a changes-requested verdict on the way, or a comparison that cannot be verified does not carry. The exact rules are in `.github/scripts/merge-only-tip.cjs`. The review thread rule still applies to a carried head.

## When Claude takes part in a review

A Claude review run posts two lines, each on its own line in a comment or review:

```text
Claude review started on head <full sha>
Claude review complete on head <full sha>
```

After a start, the gate is red until a later completion. It then stays red until the verdict that counts is no older than that completion. To release an abandoned run, post the completion line, say that the run was abandoned, and post a fresh verdict. Without these lines the rule does not apply.

## When the status updates

Pushes, label changes and PR comments run the workflow at once. A PR review, a thread reply and resolving a thread do not. They are picked up by the scheduled sweep (every 15 minutes, sometimes later) or by the next push, label change or PR comment.

The workflow and script always run from the default branch, so a PR that edits the gate does not change its own result.

## Owner steps

Agents must not do these.

- **Actions event policy.** GitHub blocks `pull_request_target` by default in public repositories. The repository owner creates a policy for `.github/workflows/review-gate.yml` that allows `pull_request_target`, `issue_comment` and `schedule`.
- **Required check.** The gate only reports until the repository owner makes `review-gate` a required status check, with its source pinned to **GitHub Actions**. Do that after a successful run.
