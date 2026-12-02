import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import express from "express";
import { table_groups, select_tables, validate_bundle, plan_import, validate_application_links, create_table_transfer_router } from "../handlers/table_transfer.js";
import { snapshot_digest, DatabaseSyncSession, open_sync_database } from "../handlers/database_sync_store.js";

const table = (name, foreign = [], primary = ["id"]) => ({ name, foreign, primary, columns: [{ Field: "id" }, { Field: "value" }] });
const manifest = { version: 4, migrations: [], tables: [table("example")] };
const snapshot = (rows) => ({ manifest, tables: { example: rows } });
const bundle = (value) => ({ format: "fracto-table-bundle", version: 1, snapshot: value, sha256: snapshot_digest(value) });

test("groups close SQL and application relationships, protect auth, and reject partial imports", () => {
  const m = { ...manifest, tables: [table("standalone"), table("parent"), table("child", [{ parent: "parent" }]), table("lore_category"), table("lore_content"), table("users"), table("auth_bootstrap_state")] };
  assert.deepEqual(table_groups(m).map((g) => g.tables), [["standalone"], ["child", "parent"], ["lore_category", "lore_content"]]);
  assert.throws(() => select_tables(m, ["child"]), /associated_tables/);
  assert.throws(() => select_tables(m, ["users"]), /not_available/);
  assert.throws(() => select_tables(m, ["standalone", "standalone"]), /invalid_transfer_tables/);
  assert.equal(select_tables(m, ["child", "parent"]).tables.length, 2);
});

test("ID matching preserves destination rows, repeats safely, and reports changed columns", () => {
  const local = snapshot([[1, "old"], [2, "local"]]), incoming = snapshot([[1, "authored"], [3, "new"]]);
  const plan = plan_import(local, incoming);
  assert.deepEqual(plan.summary, [{ name: "example", inserted: 1, updated: 1, unchanged: 0 }]);
  assert.deepEqual(plan.snapshot.tables.example, [[1, "authored"], [2, "local"], [3, "new"]]);
  assert.deepEqual(plan.conflicts, [{ table: "example", id: "[1]", columns: ["value"] }]);
  assert.equal(plan_import(plan.snapshot, incoming).summary[0].unchanged, 2);
  const composite = { ...manifest, tables: [table("example", [], ["id", "value"])] };
  assert.equal(plan_import({ manifest: composite, tables: { example: [[1, "a"]] } }, { manifest: composite, tables: { example: [[1, "b"]] } }).summary[0].inserted, 1);
});

test("bundles reject corruption, duplicate IDs, missing cells, and schema mismatch", () => {
  const good = bundle(snapshot([[1, "x"]]));
  assert.deepEqual(validate_bundle(good, manifest), good.snapshot);
  assert.throws(() => validate_bundle({ ...good, sha256: "bad" }, manifest), /checksum/);
  assert.throws(() => validate_bundle(bundle(snapshot([[1, "a"], [1, "b"]])), manifest), /duplicate_id/);
  assert.throws(() => validate_bundle(bundle(snapshot([[null, "a"]])), manifest), /duplicate_id/);
  assert.throws(() => validate_bundle(bundle(snapshot([[1]])), manifest), /invalid_transfer_bundle/);
  assert.throws(() => validate_bundle(good, { ...manifest, tables: [] }), /table_definitions/);
});

test("application-only relationships reject orphaned lore and document history", () => {
  const linked = { manifest: { tables: [
    { name: "component_documents", columns: [{ Field: "document_id" }] },
    { name: "component_document_history", columns: [{ Field: "document_id" }] },
  ] }, tables: { component_documents: [["one"]], component_document_history: [["missing"]] } };
  assert.throws(() => validate_application_links(linked), /complex_merge_required/);
  linked.tables.component_document_history = [["one"]];
  assert.doesNotThrow(() => validate_application_links(linked));
});

test("HTTP import requires a current preview and explicit changed-ID choice; validation failures never commit", async () => {
  let current = snapshot([[1, "old"]]), committed = 0, closed = 0, complex = false;
  const app = express();
  app.use(create_table_transfer_router({ catalog: async () => [{ name: "example", tables: ["example"] }], open_session: async () => ({
    manifest, snapshot: current,
    import_bundle: (bundle) => validate_bundle(bundle, manifest), warnings_for: () => [],
    prepare: async (_s, dry) => { if (complex) throw Object.assign(new Error(), { code: "transfer_complex_merge_required", status: 409 }); assert.equal(typeof dry, "boolean"); },
    commit: async () => { committed++; }, close: async () => { closed++; },
  }) }));
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const send = async (body) => { const r = await fetch(`http://127.0.0.1:${server.address().port}/import`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, data: await r.json() }; };
  const incoming = bundle(snapshot([[1, "authored"]]));
  try {
    const preview = await send({ bundle: incoming });
    assert.equal(preview.status, 200); assert.equal(committed, 0);
    assert.equal((await send({ bundle: incoming, apply: true, expected: preview.data.expected })).data.error, "transfer_choose_authored_version");
    current = snapshot([[1, "concurrent edit"]]);
    assert.equal((await send({ bundle: incoming, apply: true, replace_changed: true, expected: preview.data.expected })).data.error, "transfer_preview_changed");
    current = snapshot([[1, "old"]]);
    complex = true;
    assert.equal((await send({ bundle: incoming })).data.error, "transfer_complex_merge_required");
    assert.equal(committed, 0);
    complex = false;
    assert.equal((await send({ bundle: incoming, apply: true, replace_changed: true, expected: preview.data.expected })).data.applied, true);
    assert.equal(committed, 1); assert.equal(closed, 5);
  } finally { await new Promise((r) => server.close(r)); }
});

test("MySQL scoped bundles preserve unrelated rows, validate preview without writes, and reject unique/FK conflicts", { skip: process.env.FRACTO_DB_INTEGRATION !== "1" }, async () => {
  const schema = `fracto_transfer_test_${randomUUID().replaceAll("-", "")}`;
  const admin = await open_sync_database();
  const open = async () => { const db = await open_sync_database(); await db.query(`USE \`${schema}\``); return db; };
  let session;
  try {
    await admin.query(`CREATE DATABASE \`${schema}\``);
    await admin.query(`USE \`${schema}\``);
    await admin.query("CREATE TABLE fracto_schema_migrations (version VARCHAR(100) PRIMARY KEY, checksum VARCHAR(64)) ENGINE=InnoDB");
    const sql = readFileSync(new URL("../test-fixtures/migrations/001_baseline.sql", import.meta.url));
    await admin.execute("INSERT INTO fracto_schema_migrations VALUES (?,?)", ["001_baseline.sql", createHash("sha256").update(sql).digest("hex")]);
    await admin.query("CREATE TABLE parent (id INT PRIMARY KEY, value VARCHAR(50) UNIQUE) ENGINE=InnoDB");
    await admin.query("CREATE TABLE child (id INT PRIMARY KEY, parent_id INT, FOREIGN KEY (parent_id) REFERENCES parent(id)) ENGINE=InnoDB");
    await admin.query("CREATE TABLE unrelated (id INT PRIMARY KEY) ENGINE=InnoDB");
    await admin.query("INSERT INTO parent VALUES (1,'old'),(2,'destination')");
    await admin.query("INSERT INTO child VALUES (1,1)");
    await admin.query("INSERT INTO unrelated VALUES (42)");
    const names = ["parent", "child"];
    session = await DatabaseSyncSession.open(open, (m) => select_tables(m, names));
    assert.deepEqual(Object.keys(session.snapshot.tables).sort(), names.sort());
    const incoming = structuredClone(session.snapshot);
    incoming.tables.parent = [[1, "authored"], [3, "new"]];
    const plan = plan_import(session.snapshot, incoming);
    await session.prepare(plan.snapshot, true);
    assert.equal((await session.read_snapshot()).tables.parent.find((r) => r[0] === 1)[1], "old");
    const bad = structuredClone(plan.snapshot); bad.tables.parent.push([4, "AUTHORED"]);
    await assert.rejects(session.prepare(bad, true), (e) => e.code === "ER_DUP_ENTRY");
    const missing = structuredClone(plan.snapshot); missing.tables.child.push([2, 999]);
    await assert.rejects(session.prepare(missing, true), /foreign_key_conflict/);
    await session.prepare(plan.snapshot);
    await session.commit(); await session.close(); session = null;
    const [rows] = await admin.query("SELECT * FROM unrelated"); assert.deepEqual(rows.map((r) => r.id), [42]);
    const [parents] = await admin.query("SELECT * FROM parent ORDER BY id");
    assert.deepEqual(parents.map((r) => r.value), ["authored", "destination", "new"]);
  } finally {
    await session?.close();
    await admin.query(`DROP DATABASE IF EXISTS \`${schema}\``);
    await admin.end();
  }
});
