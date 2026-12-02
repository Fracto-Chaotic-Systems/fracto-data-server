import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { assert_transfer_compatible, is_json_column, transfer_schema_warnings } from "../handlers/table_transfer_schema.js";
import { assert_compatible, DatabaseSyncSession, open_sync_database, snapshot_digest } from "../handlers/database_sync_store.js";
import { select_tables, validate_bundle, plan_import } from "../handlers/table_transfer.js";

// Schema metadata only: the five affected tables, with no application rows.
const fixtures = JSON.parse(readFileSync(new URL("../test-fixtures/table_transfer_mysql_mariadb.json", import.meta.url), "utf8"));

test("the actual MySQL/MariaDB release schemas are compatible in both directions", () => {
  assert.doesNotThrow(() => assert_transfer_compatible(fixtures.mariadb, fixtures.mysql));
  assert.doesNotThrow(() => assert_transfer_compatible(fixtures.mysql, fixtures.mariadb));
  assert.throws(() => assert_compatible(fixtures.mysql, fixtures.mariadb), /table_definitions_mismatch/);
  assert.equal(transfer_schema_warnings(fixtures.mariadb, fixtures.mysql).length, 1);
  assert.match(transfer_schema_warnings(fixtures.mariadb, fixtures.mysql)[0], /^assets:/);
});

test("import compatibility keeps real type, column order, key and migration mismatches blocked", () => {
  const reject = (modify) => {
    const changed = structuredClone(fixtures.mariadb); modify(changed);
    assert.throws(() => assert_transfer_compatible(fixtures.mysql, changed), /mismatch/);
  };
  reject((m) => { m.tables.find(t => t.name === "assets").columns[0].Type = "bigint(20)"; });
  reject((m) => { m.tables.find(t => t.name === "assets").columns[1].Type = "varchar(44)"; });
  reject((m) => { m.tables[0].columns.reverse(); });
  reject((m) => { m.tables[0].primary = ["asset_id"]; });
  reject((m) => { m.tables[0].unique = []; });
  reject((m) => { m.tables[0].columns[1].Collation = "ascii_bin"; });
  reject((m) => { m.migrations = [{ version: "unknown", checksum: "changed" }]; });
  reject((m) => { m.version = 3; });
});

test("plain LONGTEXT is not silently treated as JSON and generated expressions stay strict", () => {
  const changed = structuredClone(fixtures.mariadb);
  const table = changed.tables.find(t => t.name === "component_documents");
  const column = table.columns.find(c => c.Field === "document_json");
  assert.equal(is_json_column(table, column), true);
  table.ddl = table.ddl.replace("CHECK (json_valid(`document_json`))", "");
  assert.equal(is_json_column(table, column), false);
  assert.throws(() => assert_transfer_compatible(fixtures.mysql, changed), /table_definitions_mismatch/);
  const generated = structuredClone(fixtures.mysql);
  generated.tables[0].columns[0].Extra = "STORED GENERATED";
  const other = structuredClone(generated); other.tables[0].ddl += " /* altered expression */";
  assert.throws(() => assert_transfer_compatible(generated, other), /table_definitions_mismatch/);
});

test("native imports into the EC2-style LONGTEXT JSON and collation schemas preserve JSON and reject collisions", { skip: process.env.FRACTO_DB_INTEGRATION !== "1" }, async () => {
  const schema = `fracto_transfer_test_${randomUUID().replaceAll("-", "")}`;
  const admin = await open_sync_database(); let session;
  const names = ["assets", "component_documents", "component_document_history"];
  const open = async () => { const db = await open_sync_database(); await db.query(`USE \`${schema}\``); return db; };
  try {
    await admin.query(`CREATE DATABASE \`${schema}\``); await admin.query(`USE \`${schema}\``);
    await admin.query("CREATE TABLE fracto_schema_migrations (version VARCHAR(100) PRIMARY KEY, checksum VARCHAR(64)) ENGINE=InnoDB");
    const migration = readFileSync(new URL("../test-fixtures/migrations/001_baseline.sql", import.meta.url));
    await admin.execute("INSERT INTO fracto_schema_migrations VALUES (?,?)", ["001_baseline.sql", createHash("sha256").update(migration).digest("hex")]);
    for (const table of fixtures.mariadb.tables.filter(t => names.includes(t.name))) await admin.query(table.ddl);
    await admin.query("INSERT INTO assets VALUES (1,'existing',1,1,0,0,1,'file','resource','fixture')");
    session = await DatabaseSyncSession.open(open, m => select_tables(m, names));
    const incoming = { manifest: { ...session.manifest, tables: fixtures.mysql.tables.filter(t => names.includes(t.name)) }, tables: {
      assets: [], component_documents: [["00000000-0000-4000-8000-000000000001", "fixture", "", 1, 1, '{"large": 9007199254740993}']], component_document_history: [],
    } };
    validate_bundle({ format: "fracto-table-bundle", version: 1, snapshot: incoming, sha256: snapshot_digest(incoming) }, session.manifest);
    const plan = plan_import(session.snapshot, incoming);
    await session.prepare(plan.snapshot, true);
    assert.equal((await session.read_snapshot()).tables.component_documents.length, 0);
    const collision = structuredClone(plan.snapshot);
    collision.tables.assets.push([2, "EXISTING", 1, 1, 0, 0, 1, "file", "resource", "fixture"]);
    await assert.rejects(session.prepare(collision, true), e => e.code === "ER_DUP_ENTRY");
    const invalid = structuredClone(plan.snapshot); invalid.tables.component_documents[0][5] = "not JSON";
    await assert.rejects(session.prepare(invalid, true));
    await session.prepare(plan.snapshot); await session.commit(); await session.close(); session = null;
    const [[row]] = await admin.query("SELECT document_json FROM component_documents");
    assert.equal(row.document_json, '{"large": 9007199254740993}');
  } finally { await session?.close(); await admin.query(`DROP DATABASE IF EXISTS \`${schema}\``); await admin.end(); }
});
