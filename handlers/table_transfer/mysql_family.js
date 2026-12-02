import { DatabaseSyncSession, read_manifest } from "../database_sync_store.js";
import { sync_error, snapshot_digest } from "../database_snapshot.js";
import { select_tables, table_groups } from "./model.js";
import { logical_manifest, portable_snapshot, native_snapshot } from "./mysql_schema.js";
import { make_bundle, validate_portable_bundle, assert_logical_compatible, schema_warnings } from "./bundle.js";
import { validate_legacy_bundle } from "./legacy.js";
import { KINDS } from "./codec.js";

/** Native SQL is shared because these engines implement the same lock/session
 * protocol. Future engines implement the session interface without this class. */
export class MysqlFamilyAdapter {
  constructor(db, engine) {
    this.db = db; this.engine = engine;
    this.capabilities = Object.freeze({ atomic_groups: true, typed_values: [...KINDS], generated_columns: false, json_values: "exact destination representation" });
  }
  async catalog() { return table_groups(await read_manifest(this.db)); }
  async open_session(names) {
    const raw = await DatabaseSyncSession.open(async () => this.db, m => select_tables(m, names));
    try {
      const snapshot = portable_snapshot(raw.snapshot);
      return {
        engine: this.engine, capabilities: this.capabilities, snapshot,
        export_bundle: () => make_bundle(snapshot, this.engine),
        import_bundle: (bundle) => {
          if (bundle.version === 1) {
            const legacy = validate_legacy_bundle(bundle, raw.manifest);
            const incoming = portable_snapshot(legacy);
            // Canonicalize old migration histories using the verified local
            // history. The legacy validator proves their compatibility first.
            incoming.manifest.migrations = snapshot.manifest.migrations;
            return validate_portable_bundle(make_bundle(incoming, "legacy"), snapshot.manifest);
          }
          return validate_portable_bundle(bundle, snapshot.manifest);
        },
        warnings_for: (manifest) => schema_warnings(snapshot.manifest, manifest),
        prepare: async (incoming, dry = false) => {
          assert_logical_compatible(snapshot.manifest, incoming.manifest);
          try {
            await raw.prepare(native_snapshot(incoming, raw.manifest), dry);
            if (!dry && snapshot_digest(portable_snapshot(await raw.read_snapshot())) !== snapshot_digest(incoming)) throw sync_error("transfer_value_not_preserved");
          }
          catch (error) {
            if (error.code === "ER_DUP_ENTRY" || error.code?.startsWith("foreign_key_conflict:")) throw sync_error("transfer_complex_merge_required");
            if (["ER_DATA_TOO_LONG", "ER_WARN_DATA_OUT_OF_RANGE", "ER_TRUNCATED_WRONG_VALUE", "ER_CHECK_CONSTRAINT_VIOLATED", "ER_CONSTRAINT_FAILED", "ER_INVALID_JSON_TEXT", "ER_INVALID_JSON_VALUE_FOR_CAST", "ER_DATA_OUT_OF_RANGE", "ER_WRONG_VALUE_FOR_TYPE"].includes(error.code)) throw sync_error("transfer_value_not_preserved");
            if (["prepared_data_mismatch", "sync_json_precision_unsupported"].includes(error.code)) throw sync_error("transfer_value_not_preserved");
            throw error;
          }
        },
        commit: () => raw.commit(), close: () => raw.close(),
      };
    } catch (error) { await raw.close(); throw error; }
  }
}

export class MysqlTransferAdapter extends MysqlFamilyAdapter {
  constructor(db) { super(db, "mysql"); }
}
export class MariaDBTransferAdapter extends MysqlFamilyAdapter {
  constructor(db) { super(db, "mariadb"); }
}
