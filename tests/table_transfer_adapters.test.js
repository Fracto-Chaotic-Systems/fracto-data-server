import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { once } from "node:events";
import express from "express";
import { create_transfer_backend, identify_mysql_family } from "../handlers/table_transfer/adapters.js";
import { logical_manifest, portable_snapshot } from "../handlers/table_transfer/mysql_schema.js";
import { encode_cell, decode_cell } from "../handlers/table_transfer/codec.js";
import { make_bundle, validate_portable_bundle, assert_logical_compatible } from "../handlers/table_transfer/bundle.js";
import { snapshot_digest } from "../handlers/database_snapshot.js";
import { open_sync_database, DatabaseSyncSession } from "../handlers/database_sync_store.js";
import { create_table_transfer_router, select_tables } from "../handlers/table_transfer.js";

const fixture = JSON.parse(readFileSync(new URL("../test-fixtures/table_transfer_mysql_mariadb.json", import.meta.url), "utf8"));

test("portable schemas agree across engines and contain no DDL or native type metadata", () => {
  const mysql = logical_manifest(fixture.mysql), maria = logical_manifest(fixture.mariadb);
  assert.doesNotThrow(() => assert_logical_compatible(mysql, maria));
  const text = JSON.stringify(mysql);
  for (const forbidden of ["CREATE TABLE", "DEFAULT_GENERATED", "varchar(", "longtext", "json_valid", '"ddl"', '"Field"']) assert.equal(text.includes(forbidden), false);
  const changed = structuredClone(maria); changed.tables[0].columns[0].type.bits = 64;
  assert.throws(() => assert_logical_compatible(mysql, changed), /table_definitions_mismatch/);
  const generated = structuredClone(fixture.mysql); generated.tables[0].columns[0].Extra = "STORED GENERATED";
  assert.throws(() => logical_manifest(generated), /transfer_unsupported_column/);
});

test("typed values retain large integers, decimals, JSON lexemes, bytes, temporal precision and SQL NULL", () => {
  const values = [
    ["integer", "18446744073709551615", "bigint unsigned"],
    ["decimal", "12345678901234567890.1234567890", "decimal(30,10)"],
    ["json", '{"n":9007199254740993,"nested":[null,true]}', "json"],
    ["binary", Buffer.from("00ff0123","hex"), "blob"],
    ["timestamp", "2026-12-01 12:34:56.123456", "timestamp(6)"],
    ["text", "Unicode: λ 🌲", "text"], ["float", 0.1234567890123456, "double"], ["float", -0, "double"],
  ];
  for (const [kind,value,Type] of values) {
    const column = { type: {kind}, nullable: true };
    const encoded = encode_cell(value, column);
    assert.deepEqual(decode_cell(encoded, column), value);
    assert.equal(encode_cell(null, column), null);
  }
  assert.throws(() => encode_cell(9007199254740992, {type:{kind:"integer"},nullable:false}), /transfer_value_unsupported/);
  assert.throws(() => encode_cell(Infinity, {type:{kind:"float"}}), /transfer_value_unsupported/);
});

test("portable bundles reject corruption and duplicate IDs before reaching a database", () => {
  const native = { manifest: fixture.mysql, tables: Object.fromEntries(fixture.mysql.tables.map(t => [t.name, []])) };
  const portable = portable_snapshot(native), bundle = make_bundle(portable, "mysql");
  assert.equal(bundle.version, 2);
  assert.deepEqual(validate_portable_bundle(bundle, portable.manifest), portable);
  assert.throws(() => validate_portable_bundle({...bundle,sha256:"bad"}, portable.manifest), /checksum/);
  const table = {name:"example",columns:[{name:"id",type:{kind:"integer",bits:64,unsigned:true},nullable:false,collation:null}],primary:["id"],unique:[],foreign:[]};
  const snapshot = {manifest:{version:1,migrations:[],tables:[table]},tables:{example:[[{type:"integer",value:"1"}],[{type:"integer",value:"1"}]]}};
  assert.throws(() => make_bundle(snapshot,"memory"), /duplicate_id/);
});

test("adapter selection is explicit, extensible and closes unsupported connections", async () => {
  assert.equal(identify_mysql_family({version:"8.0.46",comment:"MySQL Community Server - GPL"}),"mysql");
  assert.equal(identify_mysql_family({version:"11.4.9-MariaDB",comment:"MariaDB Server"}),"mariadb");
  assert.throws(() => identify_mysql_family({version:"PostgreSQL 17",comment:""}), /engine_unsupported/);
  let closed = 0;
  const connect = async () => ({end: async () => {closed++;}});
  const unsupported = create_transfer_backend({connect,identify:async()=>"unknown"});
  await assert.rejects(unsupported.catalog(), /engine_unsupported/); assert.equal(closed,1);
  const custom = create_transfer_backend({connect,identify:async()=>"example",factories:new Map([["example",()=>({catalog:async()=>[{name:"test",tables:["test"]}]})]])});
  assert.equal((await custom.catalog())[0].name,"test"); assert.equal(closed,2);
});

test("the HTTP workflow supports an independent backend without native SQL metadata", async () => {
  const manifest={version:1,migrations:[],tables:[{name:"example",columns:[{name:"id",type:{kind:"integer",bits:64,unsigned:true},nullable:false,collation:null}],primary:["id"],unique:[],foreign:[]}]};
  let current={manifest,tables:{example:[]}}, closed=0;
  const backend={catalog:async()=>[{name:"example",tables:["example"]}],open_session:async names=>{
    assert.deepEqual(names,["example"]);const snapshot=structuredClone(current);let prepared;
    return {snapshot,export_bundle:()=>make_bundle(snapshot,"example"),import_bundle:b=>validate_portable_bundle(b,manifest),warnings_for:()=>[],prepare:async(s,dry)=>{if(!dry)prepared=s;},commit:async()=>{current=prepared;},close:async()=>{closed++;}};
  }};
  const app=express();app.use(create_table_transfer_router({backend}));const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const send=async(action,body)=>{const r=await fetch(`http://127.0.0.1:${server.address().port}/${action}`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});assert.equal(r.status,200);return r.json();};
  try {
    const exported=await send("export",{tables:["example"]});assert.equal(exported.version,2);assert.equal(exported.source.engine,"example");assert.equal(closed,1);
    const bundle=make_bundle({manifest,tables:{example:[[{type:"integer",value:"9007199254740993"}]]}},"example");
    const preview=await send("import",{bundle});assert.equal(current.tables.example.length,0);assert.equal(closed,2);
    await send("import",{bundle,apply:true,expected:preview.expected});assert.equal(current.tables.example[0][0].value,"9007199254740993");assert.equal(closed,3);
  } finally {await new Promise(resolve=>server.close(resolve));}
});

test("MySQL and real MariaDB adapters transfer v2 and legacy bundles through HTTP with lossless values and rollback", { skip: process.env.FRACTO_DB_INTEGRATION !== "1" || !process.env.FRACTO_TRANSFER_MARIADB_PORT }, async () => {
  const {default:mysql} = await import("mysql2/promise");
  const connections = [open_sync_database, () => mysql.createConnection({host:"127.0.0.1",port:Number(process.env.FRACTO_TRANSFER_MARIADB_PORT),user:"root",password:process.env.FRACTO_TRANSFER_MARIADB_PASSWORD || "fracto_adapter_fixture",supportBigNumbers:true,bigNumberStrings:true,dateStrings:true,jsonStrings:true})];
  const resources = [];
  try {
    for (const [i,connect] of connections.entries()) {
      const schema = `fracto_adapter_test_${randomUUID().replaceAll("-", "")}`;
      const admin = await connect();
      resources.push({admin,schema}); await admin.query("SET SESSION time_zone='+00:00'"); await admin.query(`CREATE DATABASE \`${schema}\``); await admin.query(`USE \`${schema}\``);
      await admin.query("CREATE TABLE fracto_schema_migrations (version VARCHAR(100) PRIMARY KEY,checksum VARCHAR(64)) ENGINE=InnoDB");
      const migration=readFileSync(new URL("../test-fixtures/migrations/001_baseline.sql",import.meta.url));
      await admin.execute("INSERT INTO fracto_schema_migrations VALUES (?,?)",["001_baseline.sql",createHash("sha256").update(migration).digest("hex")]);
      await admin.query("CREATE TABLE probe (id BIGINT UNSIGNED PRIMARY KEY,label VARCHAR(20) UNIQUE,amount DECIMAL(30,10),doc JSON,bin BLOB,stamp TIMESTAMP(3)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE="+(i?"utf8mb4_unicode_520_ci":"utf8mb4_0900_ai_ci"));
      if (!i) await admin.execute("INSERT INTO probe VALUES (?,?,?,?,?,?)",["9007199254740993","authored","12345678901234567890.1234567890",'{"large": 9007199254740993}',Buffer.from("00ff01","hex"),"2026-12-01 12:34:56.123"]);
      else await admin.query("INSERT INTO probe VALUES (1,'keep',0,'null',NULL,'2026-12-01 00:00:00.000')");
      const open = async () => {const db=await connect();await db.query(`USE \`${schema}\``);return db;};
      resources[i].open=open;
      const app=express();app.use(create_table_transfer_router({backend:create_transfer_backend({connect:open})}));
      const server=app.listen(0,"127.0.0.1");await once(server,"listening");resources[i].server=server;
      resources[i].send=async(action,body)=>{const r=await fetch(`http://127.0.0.1:${server.address().port}/${action}`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
    }
    const [source,destination]=resources;
    const exported=await source.send("export",{tables:["probe"]}); assert.equal(exported.status,200);assert.equal(exported.data.version,2);assert.equal(exported.data.source.engine,"mysql");
    const bundle=exported.data;
    const preview=await destination.send("import",{bundle});assert.equal(preview.status,200,JSON.stringify(preview.data));assert.equal(preview.data.summary[0].inserted,1);assert.equal(preview.data.warnings.length,1);
    const [[before]]=await destination.admin.query("SELECT COUNT(*) AS n FROM probe");assert.equal(Number(before.n),1);
    const apply=await destination.send("import",{bundle,apply:true,expected:preview.data.expected});assert.equal(apply.status,200,JSON.stringify(apply.data));
    const stale=await destination.send("import",{bundle,apply:true,expected:preview.data.expected});assert.equal(stale.data.error,"transfer_preview_changed");
    const reverse=await destination.send("export",{tables:["probe"]});assert.equal(reverse.data.source.engine,"mariadb");
    const reversePreview=await source.send("import",{bundle:reverse.data});assert.equal(reversePreview.status,200,JSON.stringify(reversePreview.data));
    const reverseApply=await source.send("import",{bundle:reverse.data,apply:true,expected:reversePreview.data.expected,replace_changed:true});assert.equal(reverseApply.status,200,JSON.stringify(reverseApply.data));
    const collision=structuredClone(bundle), columns=collision.snapshot.manifest.tables[0].columns;
    collision.snapshot.tables.probe[0][columns.findIndex(c=>c.name==="id")].value="2";collision.snapshot.tables.probe[0][columns.findIndex(c=>c.name==="label")].value="KEEP";collision.sha256=snapshot_digest(collision.snapshot);
    const failed=await destination.send("import",{bundle:collision});assert.equal(failed.data.error,"transfer_complex_merge_required");
    const [[count]]=await destination.admin.query("SELECT COUNT(*) AS n FROM probe");assert.equal(Number(count.n),2);
    let raw=await DatabaseSyncSession.open(source.open,m=>select_tables(m,["probe"]));
    const legacy={format:"fracto-table-bundle",version:1,snapshot:raw.snapshot,sha256:snapshot_digest(raw.snapshot)};await raw.close();
    assert.equal((await destination.send("import",{bundle:legacy})).status,200);
    const [[stored]]=await destination.admin.query("SELECT id,amount,doc,HEX(bin) AS bytes,stamp FROM probe WHERE label='authored'");
    assert.equal(stored.id,"9007199254740993");assert.equal(stored.amount,"12345678901234567890.1234567890");assert.equal(stored.doc,'{"large": 9007199254740993}');assert.equal(stored.bytes,"00FF01");assert.equal(stored.stamp,"2026-12-01 12:34:56.123");
  } finally {
    for(const resource of resources.reverse()) {
      if(resource.server) await new Promise(resolve=>resource.server.close(resolve));
      await resource.admin.query(`DROP DATABASE IF EXISTS \`${resource.schema}\``);await resource.admin.end();
    }
  }
});
