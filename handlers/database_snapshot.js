import { createHash } from "node:crypto";

export const sync_error = (code, status = 409) =>
  Object.assign(new Error(code), { code, status });
export const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const snapshot_digest = (snapshot) => {
  const hash = createHash("sha256");
  const append = (value) => {
    hash.update(String(Buffer.byteLength(value)) + ":");
    hash.update(value);
  };
  append(JSON.stringify(snapshot.manifest));
  for (const table of snapshot.manifest.tables) {
    append(table.name);
    // Hash rows incrementally instead of serializing an escaped copy of the
    // entire database into one giant JavaScript string.
    const rows = snapshot.tables[table.name]
      .map((row) => JSON.stringify(row))
      .sort();
    append(String(rows.length));
    for (const row of rows) append(row);
  }
  return hash.digest("hex");
};
