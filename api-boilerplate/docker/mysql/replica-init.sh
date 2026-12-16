#!/bin/sh
# One-shot: seeds the compose `mysql-replica` from `mysql` with a GTID-consistent dump and starts replication.
set -eu

SOURCE=mysql
REPLICA=mysql-replica
src() { mysql -h "$SOURCE" -uroot -p"$MYSQL_ROOT_PASSWORD" --batch --skip-column-names "$@"; }
rep() { mysql -h "$REPLICA" -uroot -p"$MYSQL_ROOT_PASSWORD" --batch --skip-column-names "$@"; }

if [ -n "$(rep -e 'SHOW REPLICA STATUS')" ]; then
  rep -e "SET PERSIST super_read_only=ON"
  echo "replication is already configured"
  exit 0
fi

src -e "CREATE USER IF NOT EXISTS 'repl'@'%' IDENTIFIED BY '$REPLICATION_PASSWORD'; GRANT REPLICATION SLAVE ON *.* TO 'repl'@'%';"

DATABASES=$(src -e "SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT IN ('mysql','sys','information_schema','performance_schema')" | tr '\n' ' ')

rep -e "RESET BINARY LOGS AND GTIDS"
if [ -n "$DATABASES" ]; then
  mysqldump -h "$SOURCE" -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction --routines --triggers --set-gtid-purged=ON --databases $DATABASES \
    | mysql -h "$REPLICA" -uroot -p"$MYSQL_ROOT_PASSWORD"
else
  echo "no databases to copy"
fi

rep -e "SET sql_log_bin=0; CREATE USER IF NOT EXISTS 'app'@'%' IDENTIFIED BY '$APP_PASSWORD'; GRANT SELECT ON *.* TO 'app'@'%'; SET sql_log_bin=1;"
rep -e "CHANGE REPLICATION SOURCE TO SOURCE_HOST='$SOURCE', SOURCE_USER='repl', SOURCE_PASSWORD='$REPLICATION_PASSWORD', SOURCE_AUTO_POSITION=1, GET_SOURCE_PUBLIC_KEY=1; START REPLICA;"
# PERSIST, not GLOBAL: the copy must refuse writes after a restart as well, also from root.
rep -e "SET PERSIST super_read_only=ON"
echo "replication started"
