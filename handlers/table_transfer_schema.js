import { assert_compatible, digest, sync_error } from "./database_sync_store.js";

// Data bundles never execute source DDL. The destination owns storage options,
// nonunique indexes and CHECK constraints; prepare validates its native rules.
// Peer database synchronization deliberately retains its stricter DDL contract.
export function is_json_column(table, column) {
  if (column.Type?.toLowerCase() === "json") return true;
  if (column.Type?.toLowerCase() !== "longtext" || column.Collation !== "utf8mb4_bin" || !/^[a-zA-Z0-9_]+$/.test(column.Field)) return false;
  return new RegExp("\\bCHECK\\s*\\(\\s*json_valid\\s*\\(\\s*`" + column.Field + "`\\s*\\)\\s*\\)", "i").test(table.ddl || "");
}

const timestamp = (value) => typeof value === "string"
  ? value.replace(/\bcurrent_timestamp(?:\(\))?/ig, "current_timestamp")
  : value;
const column_contract = (table, column) => {
  let type = column.Type?.toLowerCase();
  if (!/zerofill/.test(type || "")) type = type?.replace(/^(tinyint|smallint|mediumint|int|bigint)\(\d+\)/, "$1");
  const json = is_json_column(table, column);
  return {
    ...column,
    Type: json ? "json" : type,
    // Different collations can change uniqueness. Destination temp indexes
    // must accept the complete merged data before any destination write.
    Collation: json ? null : column.Collation?.split("_")[0] || null,
    Default: /^(timestamp|datetime)/.test(type || "") ? timestamp(column.Default) : column.Default,
    Extra: timestamp(column.Extra || "").replace(/\bDEFAULT_GENERATED\b/ig, "").trim().toLowerCase(),
  };
};
const contract = (table) => ({
  name: table.name,
  columns: table.columns.map((column) => column_contract(table, column)),
  primary: table.primary,
  unique: [...(table.unique || [])].sort((a, b) => a.name.localeCompare(b.name)),
  foreign: [...(table.foreign || [])].sort((a, b) => a.name.localeCompare(b.name) || Number(a.position) - Number(b.position)),
  // Expressions for generated columns are not present in column metadata.
  generated_ddl: table.columns.some((c) => /VIRTUAL GENERATED|STORED GENERATED|PERSISTENT/i.test(c.Extra || "")) ? table.ddl : null,
});

export function assert_transfer_compatible(destination, source) {
  // Preserve the established migration/protocol checks, including canonical
  // migration checksums, before comparing the import-specific data contract.
  assert_compatible({ ...destination, tables: [] }, { ...source, tables: [] });
  const sorted = (manifest) => manifest.tables.map(contract).sort((a, b) => a.name.localeCompare(b.name));
  if (digest(sorted(destination)) !== digest(sorted(source))) throw sync_error("table_definitions_mismatch");
}

export function transfer_schema_warnings(destination, source) {
  const warnings = [];
  for (const table of destination.tables) {
    const incoming = source.tables.find((t) => t.name === table.name);
    const changed = table.columns.filter((column, i) => !is_json_column(table, column) && column.Collation !== incoming.columns[i].Collation).map((c) => c.Field);
    if (changed.length) warnings.push(`${table.name}: destination text collations differ for ${changed.join(", ")}. Destination unique-key rules are checked before importing.`);
  }
  return warnings;
}
