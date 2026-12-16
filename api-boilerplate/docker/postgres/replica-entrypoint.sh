#!/bin/sh
# Bootstraps a streaming replica of the compose `postgres` service on first start, then runs it.
set -eu

PGDATA="${PGDATA:-/var/lib/postgresql/18/docker}"
PRIMARY_HOST="${PRIMARY_HOST:-postgres}"
SLOT="${REPLICATION_SLOT:-replica1}"

if [ ! -s "$PGDATA/PG_VERSION" ]; then
  until pg_isready -h "$PRIMARY_HOST" -U "$PRIMARY_USER" -q; do sleep 1; done

  PGPASSWORD="$PRIMARY_PASSWORD" psql -h "$PRIMARY_HOST" -U "$PRIMARY_USER" -d postgres -v ON_ERROR_STOP=1 -v rp="$REPLICATION_PASSWORD" -v slot="$SLOT" <<'SQL'
SELECT format('CREATE ROLE replicator WITH REPLICATION LOGIN PASSWORD %L', :'rp')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'replicator') \gexec
SELECT pg_create_physical_replication_slot(:'slot')
WHERE NOT EXISTS (SELECT 1 FROM pg_replication_slots WHERE slot_name = :'slot');
SQL

  mkdir -p "$PGDATA"
  chown -R postgres:postgres "$(dirname "$PGDATA")"
  chmod 700 "$PGDATA"
  gosu postgres env PGPASSWORD="$REPLICATION_PASSWORD" \
    pg_basebackup -h "$PRIMARY_HOST" -U replicator -D "$PGDATA" -X stream -S "$SLOT" -R -P
fi

exec gosu postgres postgres -c hot_standby=on
