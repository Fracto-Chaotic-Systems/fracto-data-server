# Historical migration fixtures

Immutable SQL snapshots for isolated compatibility and verification tests. These are not live migration inputs. The root runner retains the canonical historical migration filenames and checksums.
# Table transfer schemas

`table_transfer_mysql_mariadb.json` contains only schema metadata for the five
affected release tables from MySQL dev and MariaDB EC2. It contains no application
records or credentials. It covers JSON aliases, collations, timestamp metadata,
integer display widths and table ordering. Native tests create an isolated
database from its DDL and remove that database afterwards.
