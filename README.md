# fracto-data-server

This service initializes opt-in Node telemetry at its HTTP entry point and uses
explicit SDK transport wrappers for outbound calls. Root supplies private scoped
credentials; request/child activity records preserve originating trace context.
See the root checkout's `docs/server-telemetry.md` for enablement, retained error
queries and coverage limits. Application response bodies are unchanged.

The entry point uses the SDK CORS middleware for valid single-origin responses
and preflight handling. It preserves the existing configured-UI credential
policy and the `Content-Type, X-Requested-With` request-header allowlist.

Authored component persistence is in [components/README.md](components/README.md):
bounded save/load/list APIs, strict shared document validation and atomic expected-
revision writes. Migration 024 adds its independent document table; migration 025
adds each document's logical folder in the component category's folder tree;
migration 026 adds the component change history.

The environment asset database registry, SQL and migration 019 are owned here;
see [environment/README.md](environment/README.md). The asset service registers
allowlisted provenance through `PUT /internal/environment-assets/:id`; this
service never opens model files. Application schema migrations belong under
`database/migrations/`, discovered by the root infrastructure runner. Run
`npm run test:environment` for validation and registry persistence tests.

Express and MySQL service for Fracto's persistent data and computational endpoints. It listens on port 3002 and handles tile metadata, assets, lore, minibrots, orbitals, radial-point data, backups, and several fractal calculation utilities.

## Repository layout

This independent service imports shared functionality only through `@fracto/sdk`. It owns application persistence, SQL maintenance scripts and private configuration under `config/`. Cross-service calls use documented HTTP endpoints.

## Requirements

- Node 22, the validated runtime.
- MySQL reachable using this service's `config/mysql.json` settings.
- The required Fracto database schema and tables.
- Service-owned configuration files for MySQL and optional Wolfram operations.
- `mysqldump` on `PATH` for the backup endpoint.

Configuration files may contain credentials and are intentionally excluded from version control. Do not put secrets in this repository.

## Installation

Provision `config/mysql.json` inside this service checkout before starting it.
The root's `config/mysql.json` does not satisfy this requirement. Run
`npm run start:check` to check readable, valid JSON without connecting to MySQL
or printing credentials. `npm start` and the root startup preflight invoke this
check; the root launches the service's declared `startup_check` executable.
`npm run test:startup` reproduces a missing service config with a valid root
config, plus malformed and provisioned configuration cases. The production
image build runs these isolated regression tests without private configuration.

Controlled corrections for explicitly registered local environment/asset snapshots
are documented in [corrections/README.md](corrections/README.md). The data service
independently validates AI proposals and owns explicit approvals, transactional
application, audit and version-checked rollback. This optional Node >=22.19 CLI
does not write existing live MySQL records or expose a new HTTP endpoint.

From the root repository:

```powershell
npm ci --prefix servers/fracto-data-server
```

Or from this directory:

```powershell
npm ci
```

The project uses native ES modules.

## Authentication lookup measurements

The internal `GET /user/session/:id` route records privacy-safe aggregates for
request arrival, handler duration, MySQL connection setup, SQL execution, and
the combined database lookup in `fracto_metric_window` logs. These phases help
distinguish a request that reaches the data server but stalls from a slow
connection or query. The data server's metrics do not include the caller's
HTTP round trip; the root main server separately measures that as
`auth_user_record_lookup`. No user ID, provider subject, email, session token,
or request URL is recorded.

## CPU-bound worker tasks

The data server runs CPU-intensive, allowlisted jobs through a bounded
`WorkerTaskPool`. Its Promise and Node-style callback interfaces keep compute
work off the Express event loop, so lightweight routes such as internal user
lookups can continue to respond. Database connections and HTTP response objects
stay on the main thread; workers receive only structured-cloneable task names
and payloads. Queue capacity, worker count, and per-task timeout can be tuned
with `FRACTO_DATA_WORKER_QUEUE_LIMIT`, `FRACTO_DATA_WORKER_THREADS`, and
`FRACTO_DATA_WORKER_TIMEOUT_MS`. Saturated queues return a retryable 503 rather
than allowing unbounded queued work. Worker wait and execution times are
reported as aggregate `data_worker_task_wait` and
`data_worker_task_duration` metrics without task inputs.

## Starting the service

Preferred full-system startup from the root repository:

```powershell
npm run start:check
npm start
```

Start only the data service through the root launcher:

```powershell
node scripts/launch_service.js fracto-data-server
```

For isolated development from this directory:

```powershell
npm start
```

The local start script uses `nodemon`; the root supervisor runs `index.js` directly with a 16 GB heap limit. Do not run a second instance while port 3002 is already owned by the supervisor.

## HTTP behavior

The server accepts JSON and URL-encoded request bodies. Credentialed CORS is allowed for the configured UI origin (or explicitly enabled origins); other origins receive non-credentialed wildcard responses. Most successful database responses use `{ "result": ... }`; error handling is not yet uniform across handlers. All routes are registered in `index.js`.

### Health and logs

- `GET /` returns a plain-text welcome message.
- `GET /healthz` is the supervisor's database-aware health endpoint. It opens a
  MySQL connection and runs `SELECT 1`, returning HTTP 200 when successful or
  HTTP 503 with a redacted error code when the check fails.
- `GET /logs` returns the service log through the shared `process_logfile`
  handler. The root `GET /logs?service=data` endpoint also provides centralized
  access to these records.

### Fractal calculations

- `GET /fracto_calc` uses `r_num`, `r_den`, `theta_num`, `theta_den`, and `resolution`; returns an `output_filename`.
- `GET /solve` accepts `z_re`, `z_im`, `cardinality`, and `path_factor`; returns `result_re` and `result_im`.
- `GET /hyper_complex_buffer` accepts `re`, `im`, `hn`, `hc`, `scope`, and `width`; returns a calculated canvas buffer.
- `GET /utils/farey_sequence` returns Farey-sequence data.

Calculation endpoints can be CPU intensive. Validate numeric inputs and use conservative resolutions when calling them interactively.

### Radial points

- `GET /radian_data` reads stored radial data using `theta_num`, `theta_den`, and `precision`.
- `PUT /radial_point` stores radial-point information. Supported fields include rational radius and angle components, point and seed coordinates, cardinality, iterations, magnitude, resolution, and focal coordinates.

### Persistent orbital discovery

`/orbital-data` starts bounded discovery jobs from one selected
`free_bailiwicks.core_point` (freeform, inline, or nodal), stores independent ordered cycles and exact Julia
landing ratios, and retrieves joined progressions. It uses the existing SDK
solvers/ray calculations and data-worker pool. Apply root migrations 007–010 first;
there is no automatic backfill. See [ORBITAL_DATA.md](ORBITAL_DATA.md) for the
request contract, authorization, numerical limits, recovery, and the opt-in
single-core-point MySQL verification.
The Study UI's narrow, configured-origin-only calculation route accepts one
selected entry ID with an empty body. Stored headers expose an indexed primary
`free_bailiwick_id`, while reads still use the exact core parameter to retain
every distinct orbital at that point.

### Minibrots

- `GET /minibrots` filters records with optional `is_node` and `is_inline` query parameters. `limit` may request up to 20,000 records per category (the default is 5,000), which is useful for randomized detector benchmarks.

- `PUT /minibrot` inserts a minibrot using a JSON request body; it does not update an existing record.
- `GET /minibrot/:id/ray-paths` lazily retrieves the selected record's versioned ray cache.
- `PUT /minibrot/:id/ray-paths` saves one calculated group using a row-locked quality merge.

Ray geometry is excluded from both `/minibrots` and generic `/query?table=free_bailiwicks` lists.
The new routes retain the normal enabled-user middleware when authentication is configured.
Migration 003 adds a nullable JSON field; missing schema returns an explanatory 503.
Large caches are asynchronously compressed transparently inside that field. Saves
preserve record core/period and explicitly retain the minibrot's `updated_at`.
See [the shared cache contract](../../sdk/orbitals/RAY_CACHE.md) for payloads,
limits, versioning, cache eligibility, rollout and the published ray-theory basis.

### Experimental pyramid detector

`GET /orbital_pyramid?re=<real>&im=<imaginary>` invokes the derivative-pyramid-only cardinality detector. The equivalent `GET /orbital_spectrum?...&detection_mode=pyramid_only` form is also supported, with `detection_mode=pyramid` retained as a compatibility alias. This path is experimental and is intended for measurement only; production Newton and circuitry workflows continue to use the established spectral/return detection paths.

### Assets

- `GET /asset` looks up one asset using fields such as `asset_id`, dimensions, focal point, scope, filename, public URL, and asset type.
- `GET /assets` returns asset records.

### Tiles

- `GET /tiles` returns tile records, optionally filtered by `folder`.
- `GET /tile` reads one tile using `short_code`.
- `PUT /tile` inserts tile metadata from a JSON body; it does not update existing rows.
- `GET /tile_coverage` returns stored coverage for a requested `level`.

These database records are separate from the tile server's compiled in-memory index.

### Orbitals

- `GET /orbital` calculates one orbital from `re`, `im`, and `limit`.
- `GET /orbitals` returns the established `FractoFastCalc.calc()` series
  (with `pattern` unique points plus a closing duplicate) and a bounded seed
  survey over both real and imaginary seeds `[-1.5, 1.5]` at 0.025 intervals. The
  survey uses `FractoCardinality()` with each seed passed through its `seed`
  option and a fixed 4,096-iteration horizon per sample (adaptive expansion is
  disabled so the full plane scan remains bounded). For parameters outside
  the main cardioid, the SDK uses its seeded fast-calculator fallback at
  `seed_level: 0.00625` and an explicit `seed_iteration_limit` (100,000 by
  default). All parameter domains stream a shared pattern/iteration canvas
  buffer, including escape iteration counts. Candidate point lists retain
  their detector/calculator provenance. Candidates are
  observational, not mathematical proof.
  The survey runs in the bounded compute-worker pool so this expensive scan
  does not delay the legacy chart or block other data-server requests. The
  initial response includes a survey job ID and progress; poll
  `GET /orbitals/seed-survey/:job_id` for progress and completion. Progress
  advances once per completed image row, streaming candidate deltas and row
  buffers that are accumulated for polling clients. A newer focal-point request cancels the older
  queued or running survey so obsolete scans cannot occupy the bounded pool;
  repeated requests for the same active focal point reuse its job. Jobs are
  process-local and expire after 15 minutes. The survey does not alter
  zero-seed `calc()` behavior. Its response also
  gives the range of each plotted orbit's maximum distance from its points to
  `Q`. Detector-driven Newton refinement is provided
  separately by `/orbital_newton` and is not repeated by this endpoint.
- `GET /circuitry?re=<re>&im=<im>` samples a smooth closed curve around the
  periodic orbit for the Mandelbrot parameter `c = re + im*i`. Optional
  `samples` controls the number of returned `{t, C:{re, im}}` values and
  `looped_points=true` selects the alternate normal orientation, and
  `interpolation=radial_sweep` selects the polar radial-sweep interpolator
  instead of the default Hermite interpolator. In radial-sweep mode, `t` is
  the unwrapped sweep angle around `Q`.
  `optimize_polarity=true` exhaustively tests per-point normal polarities for
  small orbits, selecting the result using normalized arc length, tangent
  variation, tangent-reversal penalties, and directional angular sweep around
  `Q`. Curve normals use the ray from
  `Q = (1 - sqrt(1 - 4P)) / 2` to each orbital point. The response includes
  `Q`, the center used for those rays, and the score components. Orbital
  discovery uses `FractoFastCalc`, allowing deep periodic orbits to require
  millions of iterations. Without `samples`, 50 values are generated between
  each pair of orbital points so integer `t` values are represented exactly.

### Lore

- `GET /lore_categories` returns lore categories.
- `GET /lore_content?id=<id>` returns one content record.
- `GET /lore_content_list?category_id=<id>` lists content for a category.
- `PUT /lore_storage` inserts or updates lore content and metadata from a JSON body.

### Backup

- `GET /backup?table=<name>` invokes `mysqldump` for one table and writes output under the root `backup/` directory.

This endpoint executes an external database utility and changes local state. Restrict it to trusted administrative callers. Its current implementation assumes local filesystem paths and MySQL command-line availability.

## Database access

`mysql.js` creates `mysql2` connections using `config/mysql.json` and exposes shared `select`, `insert`, `update`, connect, and disconnect helpers.

Several helpers dynamically construct table, column, ordering, filtering, and update fragments. Treat route inputs as trusted-only until these operations use allowlists and parameterized SQL consistently. The service should not be exposed directly to an untrusted network in its current form.

Likely database domains include tile metadata and coverage, assets, minibrots, lore, radial points, and orbitals. Schema creation and migration are not managed by this repository.

## Important modules

### Request handlers

- `handle_tile.js`, `handle_tiles.js`, `handle_coverage.js`: tile persistence.
- `handle_asset.js`: asset records.
- `handle_lore.js`: lore content and categories.
- `minibrots.js`: minibrot persistence.
- `radial_points.js`: radial data.
- `handle_orbital.js`: orbital calculations.
- `fracto_calc.js`, `solve.js`, `hyper-complex.js`: computation endpoints.
- `handle_backup.js`: database export.

### Experimental and maintenance code

Files such as `beast_mode.js`, `beast_mode_data.js`, `core_calc.js`, `orbitals_not.js`, `polynomial.js`, and `wolfram.js` are not registered as HTTP routes in `index.js`. Some execute calculations or sample requests when run directly. Review their code and side effects before invoking them.

`farey_sequence.csv` and `handlers/orbitals_out.json` are repository data artifacts used by calculation work.

## Shared root dependencies

The service relies on root-owned resources, including:

- `constants.js` for port definitions.
- `utils.js` for child-process helpers used by backups.
- `sdk/` numerical and fractal utilities imported by handlers.
- `config/mysql.json` for database access.
- `config/wolfram.json` for Wolfram-related experiments.
- `backup/` for generated SQL exports.

Changes to these files belong in the root repository.

## Validation

From the root repository:

```powershell
npm run check
npm run start:check
```

For a manual health check:

```powershell
node scripts/launch_service.js fracto-data-server
Invoke-WebRequest -UseBasicParsing http://127.0.0.1:3002/
```

Stop the launcher with Ctrl+C afterward.

The service's `npm test` command runs its Node test suite. Review coverage for the endpoint or worker being changed; passing unit tests do not establish live MySQL integration or complete endpoint-contract coverage.

## Logs and troubleshooting

When supervised by the root process, output is appended to `logs/fracto-data-server-log-YYYY-MM-DD.txt` in the root repository.

Common failures:

- **Database connection errors:** verify `config/mysql.json`, MySQL availability, credentials, and schema.
- **Missing shared module:** restore this repository to `fracto/servers/fracto-data-server/`.
- **Port 3002 already in use:** stop the existing supervisor or isolated service.
- **Backup errors:** verify `mysqldump` is installed and the root `backup/` directory is writable.
- **Repository update blocked:** commit, stash, or revert tracked changes in this repository.
- **Unexpected calculation latency:** reduce resolution/limits and inspect the dated service log.

The normal service middleware requires an enabled user when `FRACTO_AUTH_REQUIRED=true`; internal service calls may use the configured private token. Administrative routes have additional administrator checks. Do not describe this service as having no authentication middleware.

## Independent survey grid and canvas dimensions

`GET /orbitals/seed-survey` accepts independent square dimensions:

- `grid_size`: positive integer samples per side, default `121`.
- `canvas_size`: positive integer display pixels per side, default `grid_size`.
  This is response metadata; it never changes sample count or coordinates.
- `sampling`: `bounds` (default) includes both seed bounds, or `centers` samples
  cell centers. A 1×1 grid samples `(0, 0)` with zero step in either mode.
- `encoding`: `rows` (default) streams decoded pattern/iteration rows, or
  `packed` streams the established 13-byte records. Either works at any grid size.

For example, `?re=0&im=0&grid_size=157&canvas_size=350` computes 24,649 values
for a 350×350 display. `grid_size=157&canvas_size=80` computes the same grid.
The browser scales the grid using the shared SDK renderer; the data service
never resamples the numerical data to match the display.

`resolution` remains a grid-size alias; conflicting `resolution` and `grid_size`
values return HTTP 400. Legacy `resolution=1024` requests without `grid_size`
retain center sampling and packed encoding unless explicitly overridden.
New `grid_size` requests have no size-dependent sampling or encoding behavior.
Job start, polling, and final results report `grid_size`, `resolution`,
`canvas_size`, `sampling`, and `encoding`. The job identity includes these
options. Existing polling field names (`render_batch`, `canvas_buffer_batch`,
`render_mode`) remain compatible; `render_mode` now means packed encoding.

All integer sizes within configured capacity are accepted rather than a fixed
list. `FRACTO_SURVEY_MAX_GRID_SIZE` defaults to `1024`;
`FRACTO_SURVEY_MAX_CANVAS_SIZE` defaults to `16384`. Set these environment
variables to fit installation capacity; both Compose application targets forward
them. Oversized, zero, negative, fractional, and non-finite dimensions are rejected
before work is submitted or buffers allocated. Existing worker queue, timeout,
and job-retention controls remain in effect. Raising the grid limit increases
sample count quadratically.

### Outside-cardioid orbital charts

`/orbital_newton` refines positive non-estimated calculator periods outside the
main cardioid with the requested Newton mode, labeling their source
`fracto_fast_calc_outside_cardioid`. Seeded non-singleton calculator results
also populate the survey's `stable_points` and magnitude range, so the orbital
points page can display both charts at points such as
`0.2693785307+0.5397724687i`. These remain numerical candidates, not period proofs.

The worlds page reads GET `/wordnet_mappings` from this service. Apply root migration
004 first. Associations remain read-only; this endpoint does not update notes.

Apply root migration 005 for world_name before deploying the updated mappings
endpoint. The all worlds name column reads that database field.

## Incremental data edits

POST /data/request provides registered single-record reads and updates, initially
for world_name and notes in wordnet_mappings. Ordinary record edits need no
migration. See handlers/data_requests/README.md for curl examples, expected-value
checks, private access and adding more tables/types. Apply schema migrations first.

Orbital jobs now have durable work-unit checkpoints and fenced execution tokens.
Canceled/interrupted work resumes from the last committed unit with unchanged
counts/rankings and completed ray work. The UI reattaches to active jobs and
exposes Cancel/Resume; legacy jobs without checkpoints need one fresh run.

Each active execution reserves one physical compute worker across survey, scan,
checkpoint writes, and landing-ray batches. Worker failure ends that execution;
resuming claims a new fenced token and may use a replacement worker. A healthy
execution is never moved between workers. Reservations are released at termination.

Calculation exclusivity uses `source_bailiwick_id`, independent of coordinates,
settings, request keys, or clients. Start/claim operations serialize on a MySQL
bailiwick advisory lock and reject competing active leases with HTTP 409
`bailiwick_busy`. Other bailiwicks can run concurrently. Read-only job lookup still
returns the active job for monitoring. A resumed checkpoint keeps its original
input snapshot and settings. This needs no additional schema migration or backfill.

## Table release bundles

The admin Servers page exposes file export/import on **This server** through
administrator-only `/table-transfer` routes. The admin proxy forwards to the
internal-service-authenticated `/internal/table-transfer` data routes:

- `GET /groups` lists standalone tables and complete associated groups.
- `POST /export` with `{ tables: ["name", ...] }` returns a versioned JSON bundle.
- `POST /import` with `{ bundle }` validates and previews the import.
- Repeat with `{ bundle, apply: true, expected, replace_changed: true }` to apply
  a reviewed preview. `expected` is returned by preview; `replace_changed` is
  required only when existing IDs differ. Destination edits invalidate previews.

Exports now use bundle version 2: an engine-neutral logical schema and typed
values, with no native DDL. MySQL and MariaDB adapters are automatically selected
from the connected server's identity. Version 1 exports remain importable; older
servers cannot read version 2, so update destinations before exchanging new
exports. See [the adapter contract](handlers/table_transfer/README.md) for the
backend/session interface, typed-value representation and future engine support.

Bundle rows retain their primary IDs, including composite keys. New IDs insert;
matching unchanged IDs are skipped; changed IDs require an explicit choice to
replace them with the authored version. Destination-only IDs are preserved.
Use one authoring server per group and distribute its export with a feature
release. Run matching migrations on destinations before importing.

SQL foreign-key connected tables are inseparable. Explicit application groups
also include lore categories/content, component documents/history, environment
assets/model folders, logistic span catalogs/review samples, and orbital data
with its content-addressed ray-cache chunks. Extend these relationships in
`handlers/table_transfer/model.js` when new application links are added. User identity,
login/bootstrap state, migration history, and the existing sync-excluded tables
are unavailable for release export. Asset binaries are distributed separately.

Preview validates native MySQL unique keys, collations and foreign keys using
temporary tables without modifying destination rows. Apply locks the selected
tables, rechecks the preview and commits the complete group atomically. A unique
value under a different ID, orphaned relationship, or independently assigned IDs
may require a complicated manual merge. The UI explicitly reports unique/FK
failures and stops without saving; it never remaps IDs or deduplicates by name.
Changed IDs alone cannot prove that two independently authored records represent
the same thing, so review that warning before choosing replacement.

Bundles are limited to 32 MiB. Export smaller independent groups when possible;
oversized connected groups need a separate streaming transfer workflow. Checksums
detect accidental modification; they are not signatures or proof of authorship.
Migration histories and logical table data contracts must match. File imports
support MySQL/MariaDB integer-width and timestamp metadata differences, plus
MariaDB's validated LONGTEXT JSON alias. Destination collations and CHECK rules
remain authoritative; collation differences are shown in preview and unique-key
conflicts still stop the import. Raw DDL formatting, table order and table default
collations do not block otherwise compatible data. Peer synchronization keeps
its existing strict schema comparison. Run validation with
`node --test tests/table_transfer.test.js`; set `FRACTO_DB_INTEGRATION=1` to include
the isolated MySQL test schema, which is removed afterwards. Adapter tests are in
`tests/table_transfer_adapters.test.js`. To include real bidirectional engine
tests, also set `FRACTO_TRANSFER_MARIADB_PORT` to an isolated MariaDB test server's
loopback port; its test-only root password comes from
`FRACTO_TRANSFER_MARIADB_PASSWORD` (default `fracto_adapter_fixture`). No production
credentials or data belong in that fixture. Both temporary schemas are removed.
