import { sync_error } from "../database_snapshot.js";
import { is_json_column } from "../table_transfer_schema.js";
import { encode_cell, decode_cell } from "./codec.js";

function logical_type(table, column) {
  if (/VIRTUAL GENERATED|STORED GENERATED|PERSISTENT/i.test(column.Extra || "")) throw sync_error("transfer_unsupported_column");
  if (is_json_column(table, column)) return { kind: "json" };
  const type = column.Type.toLowerCase();
  let match;
  if ((match = /^(tinyint|smallint|mediumint|int|bigint)(?:\(\d+\))?( unsigned)?$/.exec(type)))
    return { kind: "integer", bits: {tinyint:8,smallint:16,mediumint:24,int:32,bigint:64}[match[1]], unsigned: Boolean(match[2]) };
  if ((match = /^decimal\((\d+),(\d+)\)( unsigned)?$/.exec(type))) return { kind: "decimal", precision: Number(match[1]), scale: Number(match[2]), unsigned: Boolean(match[3]) };
  if (/^(double|float)$/.test(type)) return { kind: "float", bits: type === "float" ? 32 : 64 };
  if ((match = /^(char|varchar)\((\d+)\)$/.exec(type))) return { kind: "text", fixed: match[1] === "char", length: Number(match[2]) };
  if (/^(tinytext|text|mediumtext|longtext)$/.test(type)) return { kind: "text", max_bytes: {tinytext:255,text:65535,mediumtext:16777215,longtext:4294967295}[type] };
  if ((match = /^(binary|varbinary|bit)\((\d+)\)$/.exec(type))) return { kind: "binary", fixed: match[1] !== "varbinary", [match[1] === "bit" ? "bits" : "length"]: Number(match[2]) };
  if (/^(tinyblob|blob|mediumblob|longblob)$/.test(type)) return { kind: "binary", max_bytes: {tinyblob:255,blob:65535,mediumblob:16777215,longblob:4294967295}[type] };
  if ((match = /^(date|time|datetime|timestamp)(?:\((\d+)\))?$/.exec(type))) return { kind: match[1], precision: Number(match[2] || 0), timezone: match[1] === "timestamp" ? "UTC" : null };
  throw sync_error("transfer_unsupported_column");
}

export function logical_manifest(native) {
  return {
    version: 1,
    migrations: native.migrations,
    tables: native.tables.map(table => ({
      name: table.name,
      columns: table.columns.map(column => {
        const type = logical_type(table, column);
        return { name: column.Field, type, nullable: column.Null === "YES", collation: type.kind === "text" && column.Collation ? { charset: column.Collation.split("_")[0], comparison: column.Collation } : null };
      }).sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
      primary: table.primary,
      unique: (table.unique || []).map(key => ({ columns: key.columns.map(c => ({ name: c.name, prefix: c.prefix || null })) })),
      foreign: (table.foreign || []).map(({name,column_name,parent,parent_column,position}) => ({name,column_name,parent,parent_column,position})),
    })),
  };
}

export function portable_snapshot(native) {
  const manifest = logical_manifest(native.manifest), tables = {};
  for (const table of manifest.tables) {
    const columns = native.manifest.tables.find(t => t.name === table.name).columns;
    tables[table.name] = native.tables[table.name].map(row => table.columns.map(column => {
      const value = row[columns.findIndex(c => c.Field === column.name)];
      return encode_cell(column.type.kind === "binary" && value !== null ? Buffer.from(value.hex, "hex") : value, column);
    }));
  }
  return { manifest, tables };
}

export function native_snapshot(portable, native_manifest) {
  const tables = {};
  for (const table of portable.manifest.tables) {
    const native_table = native_manifest.tables.find(t => t.name === table.name);
    tables[table.name] = portable.tables[table.name].map(row => native_table.columns.map(native_column => {
      const i = table.columns.findIndex(c => c.name === native_column.Field), cell = row[i];
      const value = decode_cell(cell, table.columns[i]);
      if (value === null) return null;
      if (Buffer.isBuffer(value)) return { hex: value.toString("hex") };
      if (typeof value === "boolean") return value ? 1 : 0;
      if (cell.type === "integer" && !/^bigint/i.test(native_column.Type)) {
        const integer = Number(value);
        if (!Number.isSafeInteger(integer)) throw sync_error("transfer_value_unsupported", 400);
        return integer;
      }
      return value;
    }));
  }
  return { manifest: native_manifest, tables };
}
