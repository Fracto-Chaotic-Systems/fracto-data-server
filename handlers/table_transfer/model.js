import { sync_error } from "../database_snapshot.js";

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

export function plan_import(local, incoming) {
  const tables = {}, summary = [], conflicts = [];
  let conflict_count = 0;
  for (const table of local.manifest.tables) {
    const key = (row) => JSON.stringify(table.primary.map((name) => row[table.columns.findIndex((c) => (c.name ?? c.Field) === name)]));
    const rows = new Map(local.tables[table.name].map((row) => [key(row), row]));
    let inserted = 0, updated = 0, unchanged = 0;
    for (const row of incoming.tables[table.name]) {
      const id = key(row), old = rows.get(id);
      if (!old) inserted++;
      else if (JSON.stringify(old) === JSON.stringify(row)) unchanged++;
      else {
        updated++; conflict_count++;
        const display_id = JSON.stringify(table.primary.map(name => { const cell = row[table.columns.findIndex(c => (c.name ?? c.Field) === name)]; return cell && typeof cell === "object" && "value" in cell ? cell.value : cell; }));
        if (conflicts.length < 100) conflicts.push({ table: table.name, id: display_id, columns: table.columns.filter((c, i) => JSON.stringify(old[i]) !== JSON.stringify(row[i])).map((c) => (c.name ?? c.Field)) });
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
    const index = child_table.columns.findIndex((c) => (c.name ?? c.Field) === column);
    const parent_index = parent_table.columns.findIndex((c) => (c.name ?? c.Field) === parent_column);
    if (index < 0 || parent_index < 0) throw sync_error("transfer_complex_merge_required");
    const ids = new Set(snapshot.tables[parent].map((row) => JSON.stringify(row[parent_index])));
    if (snapshot.tables[child].some((row) => row[index] !== null && !ids.has(JSON.stringify(row[index]))))
      throw sync_error("transfer_complex_merge_required");
  }
}
