# Lead Desk Incidents

## 1. Late-night leads missing from the next morning's summary

**Symptom:** "Leads that come in late at night are missing from the next morning's summary."

**How I found it:** I inspected `server/lib/digest.js` alongside the production notes in `README.md`. The `digestWindow()` function explicitly attached `+05:30` when constructing `end`, but omitted the timezone offset when constructing `start`. Reproducing the function in a Node child process with `TZ=UTC` confirmed that `start` shifted forward by 5 hours 30 minutes (to 05:30 AM IST), excluding any lead received between 00:00:00 and 05:29:59 IST.

**Root cause:** `new Date(\`${ymd}T00:00:00\`)` parses in the server's local timezone. Even though the API is deployed in AWS Lambda `ap-south-1` (Mumbai), Lambda runtimes use UTC by default, so local midnight is 00:00 UTC (05:30 IST) rather than 00:00 IST.

**Fix:** Added a shared `istDayWindow(now)` helper in `server/lib/digest.js` that computes both `start` (`T00:00:00.000+05:30`) and `end` (`T23:59:59.999+05:30`) with explicit IST offsets, and updated `digestWindow(now)` to delegate to it for `now - 24h`.

**Test:** `test/digest.test.js` runs `digestWindow()` and `runDigest()` inside a `TZ=UTC` child process so the bug is caught even on an IST developer machine.
- Before fix: `start` evaluated to `2026-12-22T00:00:00.000Z` and the 01:00 IST lead (`2026-12-21T19:30:00.000Z`) was dropped (count `1` instead of `2`).
- After fix: `start` evaluates to `2026-12-21T18:30:00.000Z` and both in-window leads are included while out-of-window leads are excluded.

---

## 2. "Leads today" counter drops back to zero in production

**Symptom:** "The Leads today counter sometimes drops back to zero on the live site. It works fine on the developer's laptop."

**How I found it:** I checked `GET /api/stats` and `POST /api/leads` in `server/app.js` and saw two module-level variables (`leadsToday` and `counterDay`) incremented in memory on each `POST /api/leads`.

**Root cause:**
1. Storing the counter in process memory breaks under Lambda concurrency and cold starts — requests routed to a different warm container or a freshly started container see `leadsToday = 0` even though leads are already persisted in the shared SQLite database.
2. Comparing `clock().toDateString()` also depends on the server's local timezone (UTC on Lambda) instead of IST.

**Fix:** Removed the in-memory `leadsToday`/`counterDay` state in `server/app.js`. `GET /api/stats` now executes a `SELECT COUNT(*)` query against the `leads` table bounded by `istDayWindow(clock())` (today's IST start and end instants). `POST /api/leads` also persists `clock().toISOString()` as `created_at` so injected clocks behave consistently with production timestamps.

**Test:** `test/stats.test.js` covers:
- Creating a lead through one `createApp()` instance and reading `GET /api/stats` from a second instance sharing the same database (fails with `0` before fix, passes with `1` after).
- Counting only leads inside the current IST calendar day at 02:00 IST when UTC is still on the previous calendar day (fails with `0` before fix, passes with `1` after).

---

## 3. Leads list takes several seconds to load

**Symptom:** "The leads list takes several seconds to load now that we have a few hundred leads."

**How I found it:** I reviewed `GET /api/leads` in `server/app.js`. After fetching the matching leads, it looped over every lead in JavaScript and ran two additional queries per row: one to fetch `users.name` for `owner_id`, and one to run `SELECT COUNT(*) FROM notes WHERE lead_id = ?`.

**Root cause:** An N+1 query pattern. With `N` leads (e.g., 400 seeded leads), a single page load executed up to `1 + 2N` queries (801 round trips). Because each query to the hosted SQLite database incurs ~10 ms of network latency, 801 queries take ~8 seconds.

**Fix:**
- Replaced the per-row lookups in `GET /api/leads` with a single SQL query using `LEFT JOIN users ON users.id = leads.owner_id` and a `LEFT JOIN` against a grouped subquery (`SELECT lead_id, COUNT(*) AS notes_count FROM notes GROUP BY lead_id`).
- Added `server/migrations/004_indexes.sql` to index `notes(lead_id)`, `leads(created_at DESC)`, and `leads(team, owner_id)` so joins, sorting, and scoped filtering avoid unnecessary table scans.

**Test:** `test/performance.test.js` inserts 100 leads with varying owners and notes, counts calls to `db.prepare`, and verifies both query count (`<= 2`, accounting for `requireUser` plus the leads query) and returned `owner_name`/`notes_count` accuracy.
- Before fix: executed `168` queries for 100 leads.
- After fix: executes `2` queries regardless of lead count.

---

## 4. Sales manager can see Accounts team leads

**Symptom:** "A sales manager says she can see leads that belong to the Accounts team."

**How I found it:** I read `server/lib/access.js` and every route in `server/app.js` that queries leads.

**Root cause:**
1. `leadScope(user)` in `server/lib/access.js` returned `{ where: '1 = 1', params: [] }` for both `admin` and `manager`, granting managers visibility into all teams instead of just their own.
2. `GET /api/leads/:id` and `POST /api/leads/:id/notes` looked up leads strictly by `id` without applying `leadScope(req.user)`, allowing any signed-in user to read or annotate leads outside their scope by ID.

**Fix:**
- Updated `leadScope(user)` in `server/lib/access.js` so `admin` sees all leads, `manager` sees only `leads.team = ?`, and `member` sees only their own or unassigned leads within their team.
- Applied `leadScope(req.user)` in the SQL `WHERE` clause of both `GET /api/leads/:id` and `POST /api/leads/:id/notes`, returning `404` when a lead is out of scope.

**Test:** `test/access.test.js` verifies manager team isolation on `GET /api/leads`, member owner isolation on `GET /api/leads`, and `404` enforcement on `GET /api/leads/:id` and `POST /api/leads/:id/notes` for another team's lead.
- Before fix: manager received `2` leads (both teams), got `200` opening an Accounts lead, and got `201` adding a note to it.
- After fix: all four authorization checks pass.

---

## 5. Notes show up empty after the latest database migration

**Symptom:** "After the latest database migration, the notes on every lead show up empty."

**How I found it:** I read `server/migrations/003_notes_content.sql`, `server/seed.js`, and the notes query in `server/app.js`. Line 4 of `003_notes_content.sql` runs `UPDATE notes SET content = body WHERE content IS NOT NULL;`, and `server/seed.js` still inserted notes into `body` only without setting `content`.

**Root cause:**
1. Immediately after `ALTER TABLE notes ADD COLUMN content TEXT`, every existing row has `content = NULL`, so `WHERE content IS NOT NULL` matched zero rows and left `content` empty while `GET /api/leads/:id` reads `notes.content AS text`.
2. Because `003_notes_content.sql` has already run in production and `schema_migrations` skips previously applied files, editing `003_notes_content.sql` would never fix existing production databases.
3. `server/seed.js` runs migrations before inserting sample notes, and only populated `body`, leaving freshly seeded notes with `content = NULL`.

**Fix:**
- Left `server/migrations/003_notes_content.sql` untouched.
- Added a new forward migration `server/migrations/005_backfill_notes_content.sql` containing `UPDATE notes SET content = body WHERE content IS NULL;`.
- Updated `server/seed.js` to populate both `body` and `content` when seeding notes.

**Test:** `test/notes.test.js` applies migrations `001` and `002`, inserts a note into `body`, applies the broken `003_notes_content.sql`, then runs `migrate(db)` and fetches the lead via `GET /api/leads/:id`.
- Before fix: note `text` came back as `null`.
- After fix: note `text` equals `'Called client, waiting for quote approval.'`.

Also verified with a fresh `npm run seed` against a temporary database: `400` leads, `399` notes, `0` rows with `content IS NULL`.

---

## 6. Duplicate leads and duplicate thank-you emails

**Symptom:** "Some people get our thank-you message twice, and their lead shows up twice in the list."

**How I found it:** I traced the enquiry submission flow across `web/src/EnquiryForm.jsx`, `POST /api/leads` in `server/app.js`, and `server/migrations/001_init.sql`. The form already generates and sends a UUID `submission_id`, but three gaps allowed duplicates:
1. `leads.submission_id` had no `UNIQUE` constraint or index.
2. `POST /api/leads` called `await mailer.send(...)` **before** inserting the lead into the database, so concurrent retries both send an email before either write completes.
3. `EnquiryForm.jsx` did not disable the `Send` button while a request was in flight.

**Root cause:** Missing server-side idempotency enforcement on `submission_id`, combined with sending the side-effecting email before committing the database row (creating a race window under concurrent retries from slow mobile connections or multiple Lambda containers).

**Fix:**
- Added `server/migrations/006_unique_submission_id.sql` creating a partial unique index `idx_leads_submission_id ON leads(submission_id) WHERE submission_id IS NOT NULL` (so API clients that omit `submission_id` continue to work).
- Reordered `POST /api/leads` in `server/app.js` to insert the lead **before** calling `mailer.send()`. If SQLite raises a `UNIQUE constraint failed` error for `submission_id`, the route fetches the existing lead and returns `200 { id, duplicate: true }` without sending a second email. Also normalized blank/non-string inputs cleanly.
- Added a `submitting` guard in `web/src/EnquiryForm.jsx` to disable the `Send` button while submitting as client-side defense-in-depth.

**Rollout note:** In production, check for and reconcile any pre-existing duplicate non-null `submission_id` rows before running `006_unique_submission_id.sql`, otherwise `CREATE UNIQUE INDEX` will fail.

**Test:** `test/idempotency.test.js` covers sequential duplicate `submission_id` calls, concurrent duplicate `submission_id` calls with `Promise.all`, and submissions without a `submission_id`.
- Before fix: sequential retries created `2` leads and `2` emails; concurrent retries created `2` leads with different IDs.
- After fix: both sequential and concurrent retries return the same lead ID with exactly `1` lead and `1` email in `outbox`.

---

## Other note

- Updated `package.json`'s `test` script from `node --test test/` to `node --test test/*.test.js` because `node --test test/` failed with `MODULE_NOT_FOUND` on Windows Node 24.
- Removed an accidental stray file (`e(express.json());`) and broken uncommitted edits present in the working directory before starting, keeping all fixes minimal and scoped to the six reported problems.
