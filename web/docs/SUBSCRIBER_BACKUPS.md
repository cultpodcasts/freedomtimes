# Newsletter subscriber database: backups and restores

Operations rules for the newsletter's subscriber data, decided on [#301](https://github.com/cultpodcasts/freedomtimes/issues/301) (30 Dec 2026) and ticketed as [#334](https://github.com/cultpodcasts/freedomtimes/issues/334). Subscriber data is personal data.

**State when written:** the subscriber database does not exist yet; [#232](https://github.com/cultpodcasts/freedomtimes/issues/232) sets it up. Nothing here has been tried against a Turso account. **A restored subscriber database cannot yet be put into use**: that needs [#357](https://github.com/cultpodcasts/freedomtimes/issues/357) and [#359](https://github.com/cultpodcasts/freedomtimes/issues/359).

## Rules

1. The subscriber list and delivery records are in a database of their own, never the article (EmDash) database.
2. Article database backups carry no subscriber data.
3. Subscriber database backups are kept **at most 30 days**. No long-term file copies.
4. After a restore, erasures and unsubscribes are re-applied **before anything is sent**.

The 30-day period was Claude's pick under Jon's instruction, not legal advice.

**Exception to the backup-before-change rule.** [AGENTS.md](../../AGENTS.md) guardrail 2 says to export or branch a database before changing it. Never do either to the subscriber database. AGENTS.md does not yet name this exception ([#360](https://github.com/cultpodcasts/freedomtimes/issues/360)), so until it does, agents do not write to the subscriber database at all.

## Before the first signup

- Give the plugin the external store ([plugin README, External subscriber database](https://github.com/cultpodcasts/emdash-newsletter#external-subscriber-database)) **before anyone signs up**. The list cannot be moved afterwards. Until then it is kept in the article database, and so in every article backup, including the local `.db` copies, which have no age limit.
- Staging with the newsletter but no external store keeps signups in the staging article database. Use only your own test addresses there.
- Check the Turso plan (see below).
- Where the privacy text states how long backups are kept, allow for twice the restore window, plus 5 days on a paid plan.

## Backups

The only backup is Turso [point-in-time restore](https://docs.turso.tech/features/point-in-time-recovery). It is automatic, and old points expire by themselves.

| Turso plan | Restore window | Allowed |
|------------|----------------|---------|
| Free | 24 hours | yes |
| Developer | 10 days | yes |
| Scaler | 30 days | **no** |
| Pro | 90 days | **no** |
| Enterprise | custom | only if 10 days or less |

The window must be well under 30 days, because data can outlast it:

- A restored database starts as a copy of an old point, erased people included, and keeps that state in its own history for another window. So count the window twice.
- On paid plans a [deleted database can be recovered](https://docs.turso.tech/features/recover-deleted-databases) for five more days.

Developer is then at most 25 days. Check the figures against the Turso pages before relying on them, and again before any plan change.

For the subscriber database, **do not**:

- run `turso db export` or `.dump`, or otherwise write it to a file, on any machine or in CI;
- make `--from-db` backup branches, before deploys included;
- give it, or a copy of it, a name starting `prod-rollback-`, `prod-backup-`, `staging-rollback-`, `staging-backup-`, `staging-prerollback-`, `ci-rollback-` or `ci-staging-backup-`: [`turso-backup-retention.mjs`](../../scripts/turso-backup-retention.mjs) keeps some of those past 30 days and exports them to files;
- add it to the article backup scripts.

The repository and its Actions artifacts are public: no subscriber data, database URL or token goes in either.

## After any restore: what may be sent

These apply after restoring **either** database, for good:

- Resume no paused send, and approve again no cancelled send, **whenever it was cancelled**.
- Approve only posts first published after the restore was finished. A restored database may not show that an earlier post has already been mailed, and the records that stop a second copy may be missing or expired.

## Restoring the article database

This includes the disaster-recovery retarget to a `prod-rollback-*` branch. Sends are in the article database, so a restore can bring back a finished or cancelled send as unfinished, and the send task carries on with it within a minute.

1. **Before** the restore or retarget, stop sending at the email service: deactivate the access key the site sends with, or pause the account's sending. This also stops signup confirmations.
2. Restore or retarget.
3. In the admin, on the Round-up page, cancel every send shown as sending or paused. Approve nothing.
4. Check that none is left unfinished, then reactivate sending.

If the email service cannot be reached to stop sending, do step 3 immediately after the restore.

## Restoring the subscriber database

A restore makes a **new** database; the one in use is not overwritten. Creating and deleting databases and setting secrets are the operator's steps. Agents do not run them. Turso commands run in WSL on Windows ([CLI_PATHS_WINDOWS.md](../../docs/CLI_PATHS_WINDOWS.md)).

### Until #357 and #359 are built

There is no way yet to re-apply erasures and unsubscribes, and restored records of expired sends would never be deleted.

- **Do not create a restored copy.** It would hold erased people's data with no date to delete it.
- Approve no send, and cancel every unfinished one. If the list in use is wrong (for example, it has lost unsubscribes), stop sending at the email service.
- The restore window keeps running: a point older than it is lost. This is the reason to build both before the newsletter goes live.

### Once both are built

1. Approve nothing from now until step 7 is done. In the admin, cancel every unfinished send, paused ones included.
2. Write down the restore point (UTC) somewhere outside both databases.
3. Create the new database, in the same group as the current one so that it stays in the location the privacy text names. The time is RFC 3339 with a zone, for example `2027-01-01T08:00:00Z`. Leave the site on the current database.

   ```bash
   turso db create freedomtimes-newsletter-restore-YYYYMMDD-HHMMSS --from-db <current-subscriber-database> --timestamp <restore-point> --group <subscriber-database-group>
   ```

4. Re-apply every erasure, unsubscribe, bounce and complaint made since the restore point to the new database, with the tool from #357. **Delete no delivery records by hand**: they are what stops a second copy.
5. Point the site's subscriber database secrets (named when #232 sets them) at the new database. Do not paste the token anywhere else.

   ```bash
   turso db show freedomtimes-newsletter-restore-YYYYMMDD-HHMMSS --url
   turso db tokens create freedomtimes-newsletter-restore-YYYYMMDD-HHMMSS
   ```

6. Run step 4 again, for anything done between steps 4 and 5.
7. Check the list, and write down the time (UTC) next to the restore point.
8. Delete the replaced database: it is a second copy of subscriber data. If it is needed to investigate, keep it no longer than 10 days.

**A later restore** must not use a point before the time in step 7: the new database's history before it holds the erased people again. If it has to, re-apply from the restore point in step 2, not the later one.

Signups and confirmations made after the restore point are lost. Counts for sends made or finished since then can read low or zero.

## If the subscriber database has been deleted

Point-in-time restore cannot bring it back. On a paid plan, recover it within five days from the Turso dashboard ([Recover Deleted Databases](https://docs.turso.tech/features/recover-deleted-databases)); this is the operator's step. On the free plan it cannot be recovered. While it is missing, signups and unsubscribes fail and no send goes out. A recovered database may have a new address and needs a new token. Cancel every unfinished send and follow [what may be sent](#after-any-restore-what-may-be-sent).
