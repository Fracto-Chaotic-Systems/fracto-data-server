import { digest, snapshot_digest, sync_error } from "../database_snapshot.js";
import { KINDS, validate_cell } from "./codec.js";

const invalid = () => { throw sync_error("invalid_transfer_bundle", 400); };
export function bundle_names(bundle) {
  if (bundle?.format !== "fracto-table-bundle" || ![1, 2].includes(bundle.version)) invalid();
  const tables = bundle.snapshot?.manifest?.tables;
  if (!Array.isArray(tables) || !tables.length || tables.length > 256 || tables.some(t => !t || typeof t.name !== "string" || !/^[a-zA-Z0-9_]+$/.test(t.name))) invalid();
  const names = tables.map(t => t.name);
  if (new Set(names).size !== names.length) invalid();
  return names;
}

export function validate_manifest(manifest) {
  if (manifest?.version !== 1 || !Array.isArray(manifest.migrations) || !Array.isArray(manifest.tables)) invalid();
  if (manifest.migrations.length > 4096 || manifest.migrations.some(m => !m || typeof m.version !== "string" || typeof m.checksum !== "string")) invalid();
  for (const table of manifest.tables) {
    if (Object.keys(table).sort().join() !== "columns,foreign,name,primary,unique" || !Array.isArray(table.columns) || !table.columns.length || table.columns.length > 512 || !Array.isArray(table.primary) || !table.primary.length || !Array.isArray(table.unique) || !Array.isArray(table.foreign)) invalid();
    const names = new Set();
    for (const column of table.columns) {
      if (!column || Object.keys(column).sort().join() !== "collation,name,nullable,type" || typeof column.name !== "string" || !/^[a-zA-Z0-9_]+$/.test(column.name) || names.has(column.name) || typeof column.nullable !== "boolean" || !KINDS.has(column.type?.kind)) invalid();
      names.add(column.name);
    }
    if (table.columns.some((c,i) => i > 0 && table.columns[i-1].name >= c.name)) invalid();
    if (table.primary.some(name => !names.has(name)) || new Set(table.primary).size !== table.primary.length) invalid();
    if (table.unique.some(key => !Array.isArray(key.columns) || !key.columns.length || key.columns.some(c => !names.has(c.name)))) invalid();
    if (table.foreign.some(f => !names.has(f.column_name) || typeof f.parent !== "string" || typeof f.parent_column !== "string")) invalid();
  }
}

const schema_contract = (manifest) => manifest.tables.map(table => ({
  ...table,
  columns: table.columns.map(c => ({ ...c, collation: c.collation?.charset || null })),
  unique: table.unique.map(key => key.columns).sort((a,b) => digest(a).localeCompare(digest(b))),
  foreign: table.foreign.map(({name, ...f}) => f).sort((a,b) => digest(a).localeCompare(digest(b))),
})).sort((a,b) => a.name.localeCompare(b.name));

export function assert_logical_compatible(destination, source) {
  validate_manifest(source); validate_manifest(destination);
  const migrations = m => [...m.migrations].sort((a,b) => a.version.localeCompare(b.version));
  if (digest(migrations(destination)) !== digest(migrations(source))) throw sync_error("migration_version_mismatch");
  if (digest(schema_contract(destination)) !== digest(schema_contract(source))) throw sync_error("table_definitions_mismatch");
}

export function validate_portable_bundle(bundle, destination) {
  bundle_names(bundle);
  if (bundle.version !== 2) invalid();
  const incoming = bundle.snapshot;
  assert_logical_compatible(destination, incoming.manifest);
  if (!incoming.tables || Object.keys(incoming.tables).sort().join() !== incoming.manifest.tables.map(t => t.name).sort().join()) invalid();
  let count = 0;
  for (const table of incoming.manifest.tables) {
    const rows = incoming.tables[table.name], keys = new Set();
    if (!Array.isArray(rows) || (count += rows.length) > 250000) invalid();
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== table.columns.length) invalid();
      row.forEach((cell, i) => validate_cell(cell, table.columns[i]));
      const id = table.primary.map(name => row[table.columns.findIndex(c => c.name === name)]);
      const key = JSON.stringify(id);
      if (id.some(v => v === null) || keys.has(key)) throw sync_error("transfer_duplicate_id", 400);
      keys.add(key);
    }
  }
  if (bundle.sha256 !== snapshot_digest(incoming)) throw sync_error("transfer_checksum_mismatch", 400);
  return incoming;
}

export function make_bundle(snapshot, engine) {
  const bundle = { format: "fracto-table-bundle", version: 2, source: { engine, adapter_version: 1 }, exported_at: new Date().toISOString(), snapshot, sha256: snapshot_digest(snapshot) };
  validate_portable_bundle(bundle, snapshot.manifest);
  return bundle;
}

export function schema_warnings(destination, source) {
  const warnings = [];
  for (const table of destination.tables) {
    const incoming = source.tables.find(t => t.name === table.name);
    const changed = table.columns.filter((c,i) => c.collation?.comparison !== incoming.columns[i].collation?.comparison).map(c => c.name);
    if (changed.length) warnings.push(`${table.name}: destination text collations differ for ${changed.join(", ")}. Destination unique-key rules are checked before importing.`);
  }
  return warnings;
}
