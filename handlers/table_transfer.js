import express from "express";
import { digest, snapshot_digest, sync_error } from "./database_snapshot.js";
import { create_transfer_backend } from "./table_transfer/adapters.js";
import { bundle_names } from "./table_transfer/bundle.js";
import { plan_import, validate_application_links } from "./table_transfer/model.js";
export { table_groups, select_tables, plan_import, validate_application_links } from "./table_transfer/model.js";
export { validate_legacy_bundle as validate_bundle } from "./table_transfer/legacy.js";

export const TRANSFER_LIMIT = 32 * 1024 * 1024;

export function create_table_transfer_router({
  backend = create_transfer_backend(),
  open_session = backend.open_session,
  catalog = backend.catalog,
} = {}) {
  const router = express.Router();
  router.use((_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });
  router.use(express.json({ limit: TRANSFER_LIMIT }));
  const safe = (fn) => async (req, res) => {
    let session, data, failure;
    try { data = await fn(req, async (names) => (session = await open_session(names))); }
    catch (error) { failure = error; }
    finally { try { await session?.close(); } catch (error) { failure ||= error; } }
    // Rollback/close must finish before a preview response permits Apply.
    if (failure) res.status(failure.status || 500).json({ error: failure.status ? failure.code : "table_transfer_failed" });
    else res.json(data);
  };
  router.get("/groups", safe(async () => ({ groups: await catalog() })));
  router.post("/export", safe(async (req, open) => {
    const session = await open(req.body?.tables);
    const bundle = session.export_bundle();
    // Leave room for the import request wrapper and preview token.
    if (Buffer.byteLength(JSON.stringify(bundle)) > TRANSFER_LIMIT - 4096) throw sync_error("transfer_bundle_too_large", 413);
    return bundle;
  }));
  router.post("/import", safe(async (req, open) => {
    const { bundle, apply = false, expected, replace_changed = false } = req.body || {};
    if (typeof apply !== "boolean" || typeof replace_changed !== "boolean") throw sync_error("invalid_transfer_request", 400);
    const names = bundle_names(bundle);
    const session = await open(names);
    const incoming = session.import_bundle(bundle);
    const warnings = session.warnings_for(incoming.manifest);
    const plan = plan_import(session.snapshot, incoming);
    validate_application_links(plan.snapshot);
    const token = digest([snapshot_digest(session.snapshot), bundle.sha256]);
    if (apply && expected !== token) throw sync_error("transfer_preview_changed");
    if (apply && plan.conflict_count && !replace_changed) throw sync_error("transfer_choose_authored_version");
    // Preparing validates native unique keys, collations, FKs and exact values.
    // Preview validates in temporary tables without changing destination rows.
    await session.prepare(plan.snapshot, !apply);
    if (apply) await session.commit();
    return { expected: token, summary: plan.summary, conflicts: plan.conflicts, conflict_count: plan.conflict_count, warnings, applied: apply };
  }));
  router.use((error, _req, res, _next) => res.status(error.status || 400).json({ error: error.type === "entity.too.large" ? "transfer_bundle_too_large" : "invalid_transfer_bundle" }));
  return router;
}
