import express from "express";
import { DatabaseSyncSession, open_sync_database, read_manifest, digest, snapshot_digest, sync_error } from "./database_sync_store.js";
import { assert_transfer_compatible, transfer_schema_warnings } from "./table_transfer_schema.js";

export const TRANSFER_LIMIT = 32 * 1024 * 1024;
// Application relationships that are not represented by SQL foreign keys.
const ASSOCIATED = [
  ["lore_category", "lore_content"],
  ["component_documents", "component_document_history"],
  ["environment_assets", "model_folders"],
  ["orbital_progressions", "orbital_ray_cache_chunks"],
  ["logistic_map_span_catalog", "logistic_map_span_review_sample"],
];
const EXCLUDED = new Set(["fracto_schema_migrations", "users", "login_events", "user_sessions", "auth_bootstrap_state"]);

export function table_groups(manifest) {
  const remaining = new Set(manifest.tables.filter((t) => !EXCLUDED.has(t.name)).map((t) => t.name));
  const edges = [...ASSOCIATED];
  for (const table of manifest.tables)
    for (const fk of table.foreign) edges.push([table.name, fk.parent]);
  const groups = [];
  while (remaining.size) {
    const group = new Set([remaining.values().next().value]);
    let size;
    do {
      size = group.size;
      for (const edge of edges)
        if (edge.some((name) => group.has(name)))
          for (const name of edge) {
            if (EXCLUDED.has(name)) throw sync_error("transfer_protected_relationship");
            if (remaining.has(name)) group.add(name);
          }
    } while (size !== group.size);
    const tables = [...group].sort();
    tables.forEach((name) => remaining.delete(name));
    groups.push({ name: tables.join(" + "), tables });
  }
  return groups;
}

export function select_tables(manifest, names) {
  if (!Array.isArray(names) || !names.length || names.some((n) => typeof n !== "string") || new Set(names).size !== names.length)
    throw sync_error("invalid_transfer_tables", 400);
  const groups = table_groups(manifest);
  const selected = new Set(names);
  for (const name of names) {
    const group = groups.find((g) => g.tables.includes(name));
    if (!group) throw sync_error("transfer_table_not_available", 400);
    if (group.tables.some((t) => !selected.has(t))) throw sync_error("transfer_requires_associated_tables", 400);
  }
  return { ...manifest, tables: manifest.tables.filter((t) => selected.has(t.name)) };
}

export function validate_bundle(bundle, manifest) {
  if (bundle?.format !== "fracto-table-bundle" || bundle.version !== 1 || !bundle.snapshot?.manifest || !bundle.snapshot.tables)
    throw sync_error("invalid_transfer_bundle", 400);
  const incoming = bundle.snapshot;
  assert_transfer_compatible(manifest, incoming.manifest);
  if (Object.keys(incoming.tables).sort().join() !== manifest.tables.map((t) => t.name).sort().join())
    throw sync_error("invalid_transfer_bundle", 400);
  for (const table of manifest.tables) {
    const rows = incoming.tables[table.name], keys = new Set();
    if (!Array.isArray(rows)) throw sync_error("invalid_transfer_bundle", 400);
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== table.columns.length) throw sync_error("invalid_transfer_bundle", 400);
      const values = table.primary.map((name) => row[table.columns.findIndex((c) => c.Field === name)]);
      const key = JSON.stringify(values);
      if (values.some((v) => v == null) || keys.has(key)) throw sync_error("transfer_duplicate_id", 400);
      keys.add(key);
    }
  }
  if (bundle.sha256 !== snapshot_digest(incoming)) throw sync_error("transfer_checksum_mismatch", 400);
  return incoming;
}

export function plan_import(local, incoming) {
  const tables = {}, summary = [], conflicts = [];
  let conflict_count = 0;
  for (const table of local.manifest.tables) {
    const key = (row) => JSON.stringify(table.primary.map((name) => row[table.columns.findIndex((c) => c.Field === name)]));
    const rows = new Map(local.tables[table.name].map((row) => [key(row), row]));
    let inserted = 0, updated = 0, unchanged = 0;
    for (const row of incoming.tables[table.name]) {
      const id = key(row), old = rows.get(id);
      if (!old) inserted++;
      else if (JSON.stringify(old) === JSON.stringify(row)) unchanged++;
      else {
        updated++; conflict_count++;
        if (conflicts.length < 100) conflicts.push({ table: table.name, id, columns: table.columns.filter((c, i) => JSON.stringify(old[i]) !== JSON.stringify(row[i])).map((c) => c.Field) });
      }
      rows.set(id, row);
    }
    tables[table.name] = [...rows.values()];
    summary.push({ name: table.name, inserted, updated, unchanged });
  }
  return { snapshot: { manifest: local.manifest, tables }, summary, conflicts, conflict_count };
}

export function validate_application_links(snapshot) {
  for (const [child, column, parent, parent_column] of [
    ["lore_content", "category", "lore_category", "id"],
    ["component_document_history", "document_id", "component_documents", "document_id"],
  ]) {
    const child_table = snapshot.manifest.tables.find((t) => t.name === child);
    const parent_table = snapshot.manifest.tables.find((t) => t.name === parent);
    if (!child_table || !parent_table) continue;
    const index = child_table.columns.findIndex((c) => c.Field === column);
    const parent_index = parent_table.columns.findIndex((c) => c.Field === parent_column);
    if (index < 0 || parent_index < 0) throw sync_error("transfer_complex_merge_required");
    const ids = new Set(snapshot.tables[parent].map((row) => String(row[parent_index])));
    if (snapshot.tables[child].some((row) => row[index] !== null && !ids.has(String(row[index]))))
      throw sync_error("transfer_complex_merge_required");
  }
}

export function create_table_transfer_router({
  open_session = (names) => DatabaseSyncSession.open(undefined, (m) => select_tables(m, names)),
  catalog = async () => { const db = await open_sync_database(); try { return table_groups(await read_manifest(db)); } finally { await db.end(); } },
} = {}) {
  const router = express.Router();
  router.use((_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });
  router.use(express.json({ limit: TRANSFER_LIMIT }));
  const safe = (fn) => async (req, res) => {
    let session;
    try { await fn(req, res, async (names) => (session = await open_session(names))); }
    catch (error) {
      const complex = error.code === "ER_DUP_ENTRY" || error.code?.startsWith("foreign_key_conflict:");
      res.status(complex ? 409 : error.status || 500).json({ error: complex ? "transfer_complex_merge_required" : error.status ? error.code : "table_transfer_failed" });
    } finally { await session?.close(); }
  };
  router.get("/groups", safe(async (_req, res) => res.json({ groups: await catalog() })));
  router.post("/export", safe(async (req, res, open) => {
    const session = await open(req.body?.tables);
    const snapshot = session.snapshot;
    const bundle = { format: "fracto-table-bundle", version: 1, exported_at: new Date().toISOString(), snapshot, sha256: snapshot_digest(snapshot) };
    // Leave room for the import request wrapper and preview token.
    if (Buffer.byteLength(JSON.stringify(bundle)) > TRANSFER_LIMIT - 4096) throw sync_error("transfer_bundle_too_large", 413);
    res.json(bundle);
  }));
  router.post("/import", safe(async (req, res, open) => {
    const { bundle, apply = false, expected, replace_changed = false } = req.body || {};
    if (typeof apply !== "boolean" || typeof replace_changed !== "boolean") throw sync_error("invalid_transfer_request", 400);
    if (bundle?.format !== "fracto-table-bundle" || bundle.version !== 1 || !Array.isArray(bundle.snapshot?.manifest?.tables) || bundle.snapshot.manifest.tables.some((t) => !t || typeof t.name !== "string"))
      throw sync_error("invalid_transfer_bundle", 400);
    const names = bundle?.snapshot?.manifest?.tables?.map((t) => t.name);
    const session = await open(names);
    const incoming = validate_bundle(bundle, session.manifest);
    const warnings = transfer_schema_warnings(session.manifest, incoming.manifest);
    const plan = plan_import(session.snapshot, incoming);
    validate_application_links(plan.snapshot);
    const token = digest([snapshot_digest(session.snapshot), bundle.sha256]);
    if (apply && expected !== token) throw sync_error("transfer_preview_changed");
    if (apply && plan.conflict_count && !replace_changed) throw sync_error("transfer_choose_authored_version");
    // Preparing validates native unique keys, collations, FKs and exact values.
    // Preview validates in temporary tables without changing destination rows.
    await session.prepare(plan.snapshot, !apply);
    if (apply) await session.commit();
    res.json({ expected: token, summary: plan.summary, conflicts: plan.conflicts, conflict_count: plan.conflict_count, warnings, applied: apply });
  }));
  router.use((error, _req, res, _next) => res.status(error.status || 400).json({ error: error.type === "entity.too.large" ? "transfer_bundle_too_large" : "invalid_transfer_bundle" }));
  return router;
}
