import { sync_error } from "../database_snapshot.js";

export const KINDS = new Set(["integer", "decimal", "float", "boolean", "text", "json", "binary", "date", "time", "datetime", "timestamp"]);
const invalid = () => { throw sync_error("transfer_value_unsupported", 400); };

export function validate_cell(cell, column) {
  if (cell === null) { if (!column.nullable) invalid(); return; }
  if (!cell || Object.keys(cell).sort().join() !== "type,value" || cell.type !== column.type.kind || typeof cell.value !== "string") invalid();
  const { type, value } = cell;
  if (type === "integer" && !/^-?(?:0|[1-9]\d*)$/.test(value)) invalid();
  if (type === "decimal" && !/^-?\d+(?:\.\d+)?$/.test(value)) invalid();
  if (type === "float" && (!Number.isFinite(Number(value)) || (String(Number(value)) !== value && value !== "-0"))) invalid();
  if (type === "boolean" && !["true", "false"].includes(value)) invalid();
  if (type === "binary" && !/^(?:[a-f0-9]{2})*$/.test(value)) invalid();
  if (type === "json") { try { JSON.parse(value); } catch { invalid(); } } // Validate only; retain original text and number lexemes.
  if (["date", "datetime", "timestamp"].includes(type) && !/^\d{4}-\d\d-\d\d(?: \d\d:\d\d:\d\d(?:\.\d{1,6})?)?$/.test(value)) invalid();
  if (type === "time" && !/^-?\d{2,3}:\d\d:\d\d(?:\.\d{1,6})?$/.test(value)) invalid();
}

export function encode_cell(value, column) {
  if (value === null) { validate_cell(null, column); return null; }
  const kind = column.type.kind;
  let text;
  if (kind === "binary") text = Buffer.isBuffer(value) || value instanceof Uint8Array ? Buffer.from(value).toString("hex") : undefined;
  else if (kind === "integer") {
    if (typeof value === "number" && !Number.isSafeInteger(value)) invalid();
    try { text = String(BigInt(value)); } catch { invalid(); }
  } else if (kind === "float") text = Object.is(Number(value), -0) ? "-0" : String(Number(value));
  else if (kind === "boolean") text = value === true ? "true" : value === false ? "false" : invalid();
  else { if (typeof value !== "string") invalid(); text = value; }
  const cell = { type: kind, value: text };
  validate_cell(cell, column);
  return cell;
}

export function decode_cell(cell, column) {
  validate_cell(cell, column);
  if (cell === null) return null;
  if (cell.type === "binary") return Buffer.from(cell.value, "hex");
  if (cell.type === "float") return Number(cell.value);
  if (cell.type === "boolean") return cell.value === "true";
  return cell.value;
}
