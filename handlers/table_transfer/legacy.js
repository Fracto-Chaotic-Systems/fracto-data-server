import { sync_error, snapshot_digest } from "../database_snapshot.js";
import { assert_transfer_compatible } from "../table_transfer_schema.js";

export function validate_legacy_bundle(bundle, manifest) {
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
