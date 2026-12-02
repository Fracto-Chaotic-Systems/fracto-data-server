# Table transfer adapters

`model.js` owns associated groups, ID matching and application relationships.
`bundle.js` owns the engine-neutral version 2 contract: logical schema, typed
cells, checksums and compatibility checks. It has no SQL or database imports.
`codec.js` validates lossless typed values without converting large JSON numbers.

`mysql_schema.js` translates MySQL-family metadata to that logical schema.
`mysql_family.js` adapts the existing native SQL session to portable snapshots.
`adapters.js` selects the explicit MySQL or MariaDB adapter from server identity.
`legacy.js` reads version 1 files; source DDL is metadata only and is never run.

A backend exposes `catalog()` and `open_session(names)`. A session exposes
`snapshot`, `export_bundle()`, `import_bundle(bundle)`, `warnings_for(manifest)`,
`prepare(snapshot, validate_only)`, `commit()` and `close()`. Prepare must check
all destination constraints without durable changes; apply must be atomic,
reject stale previews, and verify preserved values before commit. Close rolls
back abandoned work and releases locks. A new engine implements this interface
and logical-schema/value translation, then supplies its backend to the router;
the bundle and merge planner do not change. Unsupported engines/types fail
explicitly. Initial adapters use mysql2 and share native MySQL-family SQL.

Version 2 exports contain no native DDL or SQL type names. Integer/decimal/float,
JSON, binary, text and temporal values use tagged string payloads; SQL NULL
is null. Binary uses hex. JSON text retains numeric lexemes; adapters may reject
representations they cannot preserve exactly. No automatic lossy conversion is
allowed. Generated columns and unrecognized native types are currently refused.
Timestamps use UTC; dates, times and timezoneless DATETIME values retain their
literal representation and do not acquire an invented timezone.
Charset/key/type changes are incompatibilities; destination collation changes
are warnings and must pass native uniqueness validation. Schema creation and
migrations remain outside the import contract. Asset binaries travel separately.

Logical columns use ascending identifier order (code-point comparison), and
each row follows that order. Adapters translate physical column order by name.
This keeps the portable contract stable when engines store columns differently.

`open_session` transfers connection ownership to the session. It must release
resources on failure and hold a consistent destination snapshot through prepare
and commit. Shared code binds Apply to the preview checksum; the backend must
prevent concurrent destination changes while that snapshot is being applied.
Adapters project engine migration records to the common application migration
identity used by portable manifests; physical engine-specific migrations do not
become executable content in a bundle.

Run `npm run test:table-transfer` from the data service. Native tests are opt-in
with `FRACTO_DB_INTEGRATION=1`; the real MariaDB round-trip also uses
`FRACTO_TRANSFER_MARIADB_PORT` and an isolated fixture server. Normal tests need
no database connection. Unsupported values are rejected before a durable write.
