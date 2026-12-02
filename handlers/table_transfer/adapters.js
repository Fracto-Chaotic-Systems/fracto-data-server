import { open_sync_database } from "../database_sync_store.js";
import { sync_error } from "../database_snapshot.js";
import { MysqlTransferAdapter, MariaDBTransferAdapter } from "./mysql_family.js";

export function identify_mysql_family({version, comment}) {
  if (typeof version !== "string") throw sync_error("transfer_engine_unsupported");
  if (/mariadb/i.test(version)) return "mariadb";
  if (/mysql|percona/i.test(comment || "") && /^\d+\.\d+\.\d+/.test(version)) return "mysql";
  throw sync_error("transfer_engine_unsupported");
}
export async function identify_database(db) {
  const [[identity]] = await db.query("SELECT VERSION() AS version, @@version_comment AS comment");
  return identify_mysql_family(identity);
}

/** Supply connect/identify/factories for a future driver, or provide a different
 * backend to the HTTP router. No changes to portable bundles are needed. */
export function create_transfer_backend({
  connect = open_sync_database, identify = identify_database,
  factories = new Map([["mysql", db => new MysqlTransferAdapter(db)], ["mariadb", db => new MariaDBTransferAdapter(db)]]),
} = {}) {
  const open = async () => {
    const db = await connect();
    try {
      const factory = factories.get(await identify(db));
      if (!factory) throw sync_error("transfer_engine_unsupported");
      return { db, adapter: factory(db) };
    } catch (error) { await db.end(); throw error; }
  };
  return {
    catalog: async () => { const {db,adapter} = await open(); try { return await adapter.catalog(); } finally { await db.end(); } },
    open_session: async (names) => {
      const {db,adapter} = await open();
      // Native session opening owns cleanup, including failures and rollback.
      return adapter.open_session(names);
    },
  };
}
