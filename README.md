# MergeRow

MergeRow is a backend-free web app that takes **one** denormalized roster CSV
(each row is a single position-assignment, with the same person/unit/position
repeated across many rows) and reconciles it into a related set of
[Baserow](https://baserow.io) tables in a single pass. Everything runs in the
browser — Nginx just serves the static build and proxies API calls to Baserow
so there are no CORS issues.

Every entity is categorized as **New / Changed / Unchanged / Missing**, and you
commit creates, updates and deletes from one review screen. A roster is treated
as a partial export unless you say it's the full list, so rows it doesn't cover
can't be deleted by accident.

## The data model

The single CSV is normalized (fanned out) into up to four target tables, and
you choose which of them to sync on any given run:

- **Contacts** — one row per person. Key: **Email**.
- **Units** — one row per unit (e.g. `Pack 0070`). Key: **Unit name**.
- **Positions** — catalog of role types. Key: **Position name**.
- **Contact Assignments** — the join: one row per roster line, with single-value
  links to Contact / Unit / Position plus Program, Direct Contact Leader and
  Registration Expiration Date. It has no natural ID, so identity is the
  synthesized composite key **`Email | Unit | Position`** — changing someone's
  role is therefore a delete + create at the assignment level, not an in-place
  edit.

## How it works

A 4-step wizard. With a saved profile it's usually two: token and roster in,
then straight to the review.

1. **Connect** — enter a Baserow API token, drop in the roster CSV (parsed
   client-side with PapaParse), and choose each role's table: **Load tables** to
   pick by name, or type Table IDs. Untick any to skip. Save the setup as a named
   **profile** (in `localStorage`): tables, mappings, auto-create toggles and
   roster options, never the token. The last profile used is loaded next time.
2. **Map** — roster columns are auto-assigned to roles (Email, Unit, Position,
   …) and each table's fields are auto-mapped. Skipped when a profile and the CSV
   still fit; otherwise it opens with a list of what changed (a renamed column, a
   deleted field, a link to a different table). Per-link **auto-create** toggles
   default on for Units/Positions and off for Contacts, where an unmatched value
   is more likely a typo than a new person.
3. **Review** — results are shown per person. Adds and updates start ticked.
   Anything that deletes a row starts unticked, including **role changes**
   ("Den Leader → Cubmaster"): one tick adds the new role and removes the old
   one, and "keep old role too" adds without removing. Bulk All/None buttons act
   on the rows the filters show. **Refresh** re-reads Baserow and keeps your ticks.
   - **This roster is the full list** (off by default): when off, only
     assignments in units the roster covers can be removed, and everything else
     is protected and hidden. When on, anything missing from the roster can be
     removed. Baserow rows with no email are never offered for removal.
   - A field whose column isn't in the CSV is left alone, not blanked.
4. **Commit** — creates and updates run first in dependency order (Contacts,
   Units, Positions, then Contact Assignments, whose links bind to the rows just
   written), then deletes in reverse. The old half of a role change is deleted
   only if the new role was saved. A **dry run** predicts each outcome without
   writing. An **undo file** (CSV of every value about to be changed or deleted)
   downloads first by default; it's a reference for restoring by hand. Afterwards
   you can **retry only what failed**, download a report, or start the next sync.

The API token is kept in React component state only — it is never written
to `localStorage`, cookies, or any backend.

## Code layout

- `src/lib/normalize.js` — the fan-out: dedupes the flat sheet into Contacts /
  Units / Positions / Assignments and collects data-quality warnings.
- `src/lib/diff.js` — the generic, per-table New/Changed/Unchanged/Missing
  engine plus value coercion (booleans, `M/D/YYYY` → ISO dates).
- `src/lib/mapping.js` — table suggestions, schema reads, merging saved
  mappings with auto-detected ones, and the list of mapping problems.
- `src/lib/sync.js` — table slots, the per-table diffs, role-change pairing, and
  the user's selections (kept separate from the diff so they survive a refresh).
- `src/lib/commit.js` — the action list, dry run, batched commit with retry, and
  the undo/report exports.
- `src/lib/baserow.js` / `src/lib/linkResolve.js` — the Baserow REST client
  (paging, batching, rate-limit retries) and the client-side link resolver.
- `src/App.jsx` — shared state. The diff is always derived from the current CSV,
  mapping, options and Baserow rows.

## Tests

A [Vitest](https://vitest.dev) suite covers the logic, including commits against
an in-memory Baserow with refused batches, lost connections and retries:

```bash
npm test        # run once
npm run test:watch
```

## Local development

```bash
npm install
npm run dev
```

This starts the Vite dev server. Baserow API calls will hit `/api/...`
relative paths, so when developing locally you'll want a dev proxy or to
run the app through Docker (below) to exercise the Nginx proxy.

## Running with Docker

```bash
cp .env.example .env   # then edit .env with your real Baserow URL
docker compose up --build
```

This builds the app with a multi-stage Dockerfile (Node for the Vite build,
Nginx to serve the static output + proxy `/api/` to your Baserow instance)
and starts it as the `mergerow` service.

The Baserow instance is set via the `BASEROW_URL` environment variable,
read from a local `.env` file (`.env` is git-ignored, so your real URL never
ends up in version control — only the placeholder in `.env.example` is
tracked). Compose fails fast with a clear error if `BASEROW_URL` isn't set.
Nginx substitutes it into the proxy config at container start, so switching
instances later is a one-line edit to `.env` — no rebuild needed, just
`docker compose up -d` to recreate the container. Point it at Baserow Cloud
(`https://api.baserow.io`), a self-hosted instance's public hostname, or —
if Baserow runs as another container on the same `traefik` network — an
internal service name/port (e.g. `http://baserow:80`), which also sidesteps
any router NAT hairpin issues that can come up when a container calls back
out to its own public hostname.

By default the compose file expects an external Docker network called
`traefik` and routes traffic through [Traefik](https://traefik.io) using
labels — there's no `ports:` mapping because Traefik is the ingress:

```yaml
networks:
  traefik:
    external: true
```

Create the network once if it doesn't already exist:

```bash
docker network create traefik
```

Traefik is configured (via labels in `docker-compose.yml`) to route
`https://mergerow.home.tastymath.com` to this service on port 80, using the
`websecure` entrypoint and the `le` cert resolver.

If you just want to run the container standalone (no Traefik) for testing,
add a ports mapping, e.g.:

```bash
docker run --rm -p 8080:80 $(docker build -q .)
```

then open http://localhost:8080.

## Getting a Baserow API token and table ID

- Generate a **database token** from your Baserow account settings
  (**Settings → API tokens**). Database tokens only grant access to row and
  field *data* — they can't read or change table/database *structure*
  (renaming a table, etc.), which requires logging in with JWT/session auth
  instead. That's fine here: MergeRow only ever calls the data endpoints
  (list fields, list/create/update/delete rows).
- The table ID is the numeric ID visible in the table's URL, e.g.
  `https://baserow.io/database/123/table/456` → table ID `456`.

## Notes on the Baserow API

- All requests include `Authorization: Token {token}`.
- Row reads/writes use Baserow field **IDs** (sent as `field_<id>`), not
  field names, so renaming a field in Baserow won't break the mapping you
  set up in Step 2.
- Rows are read 200 per page (falling back to 100 if the server caps it), with
  pages in parallel and at most six requests in flight. A `429` is waited out.
- Writes use the batch endpoints (`/batch/`, `/batch-delete/`), up to 200 rows
  each. Baserow applies a batch all-or-nothing, so a refused one is split in half
  until the bad row is isolated and the rest are saved.
- If a create gets no answer, it may still have been saved. Retrying checks
  Baserow for the row before sending it again.
- Updates only include the fields shown as changed in the review; everything else
  on the row is left untouched.
- Field values are coerced to the shape Baserow expects for each field type:
  booleans (`YES`/`NO`↔`true`/`false`), dates (`M/D/YYYY`→ISO), and
  single/multiple-**select** fields, where the option's **id** is written (the
  data API keys options by id, not text). A select value that matches no option
  is left untouched rather than blanked.

## Relationships (link-to-table fields)

A Contact Assignment links to one Contact, Unit and Position. Links are part of
an assignment's identity, so they're written only when a row is created, never
on an update. An assignment linked to several Units in Baserow is matched by the
first one, and keeps them all when another field changes.

Names are matched to the linked table's primary field, ignoring case and
surrounding spaces, just before assignments are written. A name with no match is
created as a new row if auto-create is on for that link; otherwise only the
assignments that use it fail, with the reason shown in the commit list.

Computed fields (formula, lookup, count, rollup, created/last-modified) can't be
mapped.
