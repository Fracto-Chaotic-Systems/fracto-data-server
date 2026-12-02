# Data server handlers

`minibrot_terrain_region.js` implements GET `/minibrot/:id/terrain-region`.
It reads ID and saved display settings from the selected freeform
`free_bailiwicks` record using a bound query, omitting all other record data.
The tiles service uses it when planning terrain-cache test jobs.
Database helpers are imported lazily when a valid production request needs them.
Importing the handler or supplying mock connect/disconnect functions does not
load `config/mysql.json`, so terrain-cache unit tests run on hosts without
production database configuration.

This directory contains the HTTP handlers and calculation helpers used by the Fracto data server. Route registration is in the parent `index.js`; authentication and data access behavior should be documented alongside the handler that owns it.

## Files

- `table_transfer.js` owns file-bundle export, preview and atomic import.
  `table_transfer_schema.js` compares data contracts across MySQL/MariaDB:
  integer display widths, timestamp metadata, and validated MariaDB JSON aliases
  are normalized. Table listing order and DDL presentation/storage options are
  not data contracts. Columns/order, logical types, nullability, defaults, primary
  and unique keys, and foreign keys must match; generated expressions remain
  strict. Text collations may differ within the same character set, with preview
  warnings and destination-native uniqueness validation. Source DDL is never run.

- `orbital_data_contract.js`, `orbital_data_jobs.js`, `orbital_data_store.js`,
  `orbital_data_database.js`, and `orbital_data_routes.js` implement durable bounded orbital discovery,
  transactional progression/ratio storage, cancellation, and joined retrieval.
  See [../ORBITAL_DATA.md](../ORBITAL_DATA.md). The three new numerical task
  names remain allowlisted in `data_compute_worker.js`; no DB objects enter workers.
  The selected-bailiwick browser action also checks the configured UI Origin;
  private start/cancel endpoints keep their private authorizer. Migration 008
  adds the indexed primary source ID to new or rediscovered orbital headers.
- `beast_mode.js` approximates points along the configured polynomial orbit.
- `beast_mode_data.js` stores coefficient sets used by beast-mode calculations.
- `claim_automation.js` claims the next eligible automation job for a worker.
- `core_calc.js` performs core complex-orbit calculations and exposes an HTTP handler.
- `fracto_calc.js` handles the Fracto calculation endpoint.
- `handle_asset.js` reads asset records and builds validated asset-list queries.
- `handle_automation.js` reads and creates automation jobs.
- `handle_automation_update.js` validates and applies automation-job updates.
- `handle_backup.js` handles database backup requests.
  - `handle_circuitry.js` serves circuitry study data. Its default detector
    uses the shared adaptive evidence gate from `/orbital_newton`, increasing
    the critical-orbit horizon when a short-window candidate is ambiguous;
    `adaptive_detection=false` is available for controlled comparisons.
- `handle_coverage.js` serves tile-coverage information.
- `handle_ensure_table.js` creates or updates an allowed database table schema.
- `handle_lore.js` serves lore categories, content, and storage operations.
- `handle_orbital.js` handles orbital derivation, returns the legacy points
  series, and starts/polls process-local seeded survey jobs. The dedicated
  `GET /orbitals/seed-survey?re=...&im=...` route starts only the survey job;
  `GET /orbitals/seed-survey/:job_id` returns cumulative progress and the final
  result. Independent `grid_size` and `canvas_size` accept positive integers
  within configurable capacity; `resolution` is a compatibility grid alias.
  `sampling=bounds|centers` and `encoding=rows|packed` are independent of size.
  See the service README for defaults, validation, and environment limits.
  Regardless of the
  focal point's domain, preview rows contain `[pattern, iteration]` pairs and
  render rows use the compact row protocol consumed by the same
  `FractoCanvasBuffer`/`FractoColors` renderer. Pattern-zero pixels retain
  their iteration count so escapes receive the shared adaptive grey treatment.
  The SDK selects the calculation method for each seed; the domain flag is
  retained as metadata and does not select a different canvas renderer. The
  request's iteration limit is forwarded as `seed_iteration_limit` and defaults
  to 100,000. Render streams 13-byte-per-pixel
  row records in batches of up to 16 rows. Job buffers are process-local;
  decoded/packed task limits are five minutes/one hour, and completed jobs
  expire after 15 minutes. See `handlers/orbitals/README.md` and
  `sdk/FractoCardinality.md` for method, payload, and display semantics.
- `handle_orbital_discovery.js` detects orbital patterns for discovery requests.
- `handle_orbital_newton.js` computes detector/Newton orbital results and
  applies a two-point FractoFastCalc-cardinality fallback for
  consumers such as the orbital-points Newton-derived chart.
- `handle_orbital_spectrum.js` generates orbital spectrum and pyramid results.
- `data_compute_worker.js` runs allowlisted CPU-bound task payloads away from the data-server event loop; HTTP and database objects remain on the main thread.
- `worker_task_pool.js` provides a bounded worker-thread pool with Promise and callback completion, queue backpressure, timeouts, cancellation of queued or active work, and aggregate metrics. Cancelling active work terminates and replaces its worker slot so a stale CPU-bound task cannot hold capacity.
- `handle_query.js` executes the data server's constrained query endpoint. Tile
  previews and `handle_tiles.js` use `short_code DESC`; tiles have no `id` column.
  The query endpoint reads the live `tiles` table, not the `tiles_seed` staging
  table. A completed seed requires a separate validation and cutover before it
  supplies live queries.
- `handle_tile.js` reads and writes individual tile records.
- `handle_tiles.js` handles tile-list requests.
- `handle_users.js` provisions OIDC users, enforces bootstrap and access policy, and records authentication events. Its Express route factories adapt handlers that accept an injectable connection factory; register those factories rather than passing the three-argument handler directly, because Express uses the third argument for `next`.
- `handle_video.js` creates or uploads video records.
- `handle_video_get.js` retrieves a video record.
- `handle_video_update.js` updates video metadata and render state.
- `health.js` checks data-server health and dependencies.
- `hyper-complex.js` handles hyper-complex buffer calculations.
- `initialize_automation.js` defines and initializes the automation table.
- `initialize_users.js` defines and initializes user, login-event, and bootstrap-state tables.
- `logistic_map/initialize_span_catalog.js` creates the immutable legacy logistic-map span catalog table without seeding rows.
- `logistic_map/legacy_span_catalog.js` validates legacy span JSON while preserving its exact source objects and reports non-mutating catalog geometry summaries.
- `logistic_map/audit_legacy_span_catalog.js` runs the read-only catalog audit and can write a checksum-bound report of duplicates, overlap types, touching endpoints, gaps, and width inconsistencies.
- `logistic_map/span_catalog_audit_bifurq_v1.json` records findings for the archived first legacy catalog version; it does not normalize or verify spans.
- `logistic_map/review_span_interior.js` runs bounded Fracto calculations at selected points inside a legacy span and computes the candidate cycle multiplier.
- `logistic_map/review_span_edges.js` samples neighborhoods of reported span endpoints, records candidate multipliers and separate finite-time Lyapunov evidence, and includes the analytic period-4 birth bracket.
- `logistic_map/generate_span_render_packet.js` calculates an exploratory parameter grid, transactionally stores matching per-r review samples, and writes a versioned SHA-256 packet plus range index. Packet calculation is the source of both outputs; the files are not reconstructed from database rows, and publication across database/files/index is not atomic.
- `logistic_map/initialize_span_catalog.js` creates the immutable imported-source catalog and mutable calculation-review sample tables.
- `logistic_map/span_interior_review_bifurq_v1.json` records the first three finite-precision interior calculations for legacy source entry 0, including the distinction between machine repeat and tolerance-reduced candidate periods; these are not mathematically proven cycles.
- `logistic_map/span_edge_review_bifurq_v1.json` records pilot endpoint checks and explicitly leaves both reported endpoints unverified as event boundaries.
- `logistic_map/render_packets/` is the local output directory for generated exploratory packets and range indexes. It is Git-ignored while a durable persistence strategy is undecided, so it may be absent from a fresh checkout. The packet files are derived output, not source-of-truth data.
- `logistic_map/import_legacy_span_catalog.js` explicitly imports an archived or supplied legacy `spans.json` file with checksum/version idempotency and transactional database writes.
- `logistic_map/legacy_spans_bifurq_v1.json` is the byte-preserved legacy catalog archive used for the first import.
- `logs.js` serves data-server logs.
- `minibrots.js` handles minibrot list and detail requests.
- `orbitals_not.js` contains recursive orbital derivation helpers.
- `orbitals_out.json` contains orbital output data used by the related calculation flow.
- `polynomial.js` contains polynomial evaluation and derivative helpers.
- `radial_points.js` reads and writes radial-point data.
- `solve.js` solves complex polynomial roots for the solve endpoint.
- `status.js` reports main-server status data.
- `utils.js` provides shared data-server handler utilities, including CSV conversion and sequence handling.
- `wolfram.js` wraps Wolfram Alpha queries used by the data service.
- `orbitals/` groups active orbital calculation modules and an `archive/`
  subfolder of retired research experiments. Archived source is excluded from
  root syntax/format checks and Docker build context; historical tests may
  still import it explicitly.
- `logistic_map/` contains the logistic-map request/result contract, bounded standalone orbit calculator, cautious numerical cycle candidates, and design notes; higher-precision validation, persistence, and HTTP integration are planned next.

Keep route-specific validation and access rules near the handler that enforces them. Add or update the relevant entry here when a handler file or its responsibility changes.

`handle_orbital_newton.js` adapts positive non-estimated calculator patterns
outside the main cardioid into an explicit Newton response using the SDK's
low-level solvers. It preserves calculator provenance and leaves the SDK's
raw outside-domain return contract intact. `handle_orbital.js` includes these
seeded candidates in `stable_points` and its magnitude range, alongside their
existing pattern/iteration buffer values. See `orbitals/README.md`.

`/orbital_newton` also accepts a supplied `cardinality` (1–5000) with source
`legacy_iterative` or `caller_supplied`; this path skips detection and refines
that exact candidate in either domain. The orbital-points UI uses its existing
legacy-iterative cardinality for this request. See the orbital pipeline README.

`minibrot_ray_paths.js` owns lazy ray-cache reads and transactional per-group
writes to `free_bailiwicks.ray_paths`. `minibrot_ray_codec.js` asynchronously
compresses large documents and bounds decompression. Both minibrot list handlers
and generic free_bailiwicks queries use `MINIBROT_LIST_COLUMNS` so large geometry
is fetched only through the dedicated record endpoint. Existing minibrot writes
insert records; the new cache route is a separate update operation. See
[the cache guide](../../../sdk/orbitals/RAY_CACHE.md) for contracts, deployment
and the retained published mathematical basis. Endpoints inherit configured
service authentication and protect changed record identities with a 409 response.

## WordNet mappings

`wordnet_mappings.js` serves GET `/wordnet_mappings` behind the normal enabled-user
gate. It returns `{result: [...]}` with all mapping rows ordered by cardinality,
using an explicit field allowlist and no caching. Database failures return a generic
503. Apply root migration 004 before use; no schema is created at request time.

The mappings response includes world_name (migration 005). Names are stored
separately from WordNet sense labels and definitions.

`data_requests/` owns reusable POST /data/request validation, the table registry,
private access and transactional updates. See its README. It is the editorial
write path for world_name and notes; GET /wordnet_mappings remains read-only.

world_notes.js adapts trusted-origin browser note edits to the same transactional
editor. PUT /wordnet_mappings/:cardinality/notes accepts exactly notes and
expected_notes; it cannot alter names, associations, keys or other tables. Normal
configured service authentication still applies.

`orbital_data_scan.js` runs the shared Seed Surveys scan through worker task
`orbital_survey_discovery`, using the existing seed-survey calculation.
`orbital_data_jobs.js` persists its ranked candidates before scheduling
`orbital_landing_ratios`; legacy worker tasks remain available. See
[the persistent protocol](../ORBITAL_DATA.md) for v2 bounds and migration 009.

`orbital_ray_paths.js` owns GET/PUT `/orbital-data/:id/ray-paths`. Reads return
only caches matching the current stored orbital identity. Trusted-origin writes
revalidate geometry and merge under an orbital row lock, preserving better paths
and rejecting stale targets with 409. Migration 012 provides the separate Julia
cache table. The shared SDK owns identity/version/quality rules; the existing
compressed ray codec bounds document sizes. Failed writes roll back, and missing
schema returns the orbital router's existing 503 response.

GET `/orbital-data/:id/circuitry` interpolates the requested record's stored
points directly with the shared curve pipeline. It supports radial sweep and
Hermite (including single-point records), computes Q from the stored focal
point, and never runs detection/Newton or writes orbital data. The circuitry UI
uses this route only when an orbital selection is supplied; focal-only callers
retain the existing `/circuitry` behavior.
