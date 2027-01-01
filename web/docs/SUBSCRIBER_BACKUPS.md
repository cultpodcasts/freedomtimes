# Newsletter subscriber database: backups and restores

Operations rules for the newsletter's subscriber data, decided on [#301](https://github.com/cultpodcasts/freedomtimes/issues/301) (30 Dec 2026) and ticketed as [#334](https://github.com/cultpodcasts/freedomtimes/issues/334). Subscriber data is personal data.

**State when written:** the subscriber database does not exist yet; [#232](https://github.com/cultpodcasts/freedomtimes/issues/232) sets it up. Nothing here has been tried against a Turso account. The record needed to re-apply erasures and unsubscribes is not built ([#357](https://github.com/cultpodcasts/freedomtimes/issues/357)).

## Rules

1. The subscriber list and delivery records are in a database of their own, never the article (EmDash) database.
2. Article database backups carry no subscriber data.
3. Subscriber database backups are kept **at most 30 days**. No long-term file copies.
4. After a restore, erasures and unsubscribes are re-applied **before anything is sent**.

The 30-day period was Claude's pick under Jon's instruction, not legal advice.

## Before the first signup

- Give the plugin the external store ([plugin README, External subscriber database](https://github.com/cultpodcasts/emdash-newsletter#external-subscriber-database)) **before anyone signs up**. The list cannot be moved afterwards. Until then it is kept in the article database, and so in every article backup, including the local `.db` copies, which have no age limit.
- Staging with the newsletter but no external store keeps signups in the staging article database. Use only your own test addresses there.
- Check the Turso plan (see below).
- Where the privacy text states how long backups are kept, say the window of that plan.

## Backups

The only backup is Turso [point-in-time restore](https://docs.turso.tech/features/point-in-time-recovery). It is automatic, and old points expire by themselves.

| Turso plan | Restore window | Allowed |
|------------|----------------|---------|
| Free | 24 hours | yes |
| Developer | 10 days | yes |
| Scaler | 30 days | yes |
| Pro | 90 days | **no**, over 30 days |

Check the table against the Turso page before relying on it, and again before any plan change.

For the subscriber database, **do not**:

- run `turso db export` or `.dump`, or otherwise write it to a file, on any machine or in CI;
- make `--from-db` backup branches, before deploys included;
- give it, or a copy of it, a name starting `prod-rollback-`, `prod-backup-`, `staging-rollback-`, `staging-backup-`, `ci-rollback-` or `ci-staging-backup-`: [`turso-backup-retention.mjs`](../../scripts/turso-backup-retention.mjs) keeps some of those past 30 days and exports them to files;
- add it to the article backup scripts.

The repository and its Actions artifacts are public: no subscriber data, database URL or token goes in either.

## Restore

A restore makes a **new** database; the one in use is not overwritten. Creating and deleting databases and setting secrets are the operator's steps. Agents do not run them.

1. In the admin, cancel every unfinished send, paused ones included. **Never approve any of them again**: the restored records do not show who has had it.
2. Create the new database from a point before the damage. Leave the site on the current one for now.

   ```bash
   turso db create freedomtimes-newsletter-restore-YYYYMMDD-HHMMSS --from-db <current-subscriber-database> --timestamp <ISO-8601 time>
   ```

3. In the **new** database, delete the delivery records. With every unfinished send cancelled, none is needed to stop a second copy. Records already expired would otherwise come back and never be deleted again.

   ```sql
   DELETE FROM newsletter_deliveries;
   DELETE FROM newsletter_cleanups;
   DELETE FROM newsletter_send_positions;
   ```

   Afterwards, "Show their data" lists no earlier round-ups, and a cancelled send's counts may read zero.

4. Re-apply every erasure, unsubscribe, bounce and complaint made since the restore point to the new database.

   **There is no tool or record for this yet ([#357](https://github.com/cultpodcasts/freedomtimes/issues/357)). Until this step can be done, stop here: do not point the site at the restored database, and send nothing.** Do not do it by exporting either database to a file.

5. Point the site's subscriber database secrets at the new database, with a new token.
6. Run step 4 again, for anything done between steps 4 and 5.
7. Check, then delete the replaced database: it is a second copy of subscriber data. If it is needed to investigate, keep it no longer than 30 days.

Restoring the **article** database can also affect sends: see the plugin README on [restoring the site's database](https://github.com/cultpodcasts/emdash-newsletter#external-subscriber-database).
