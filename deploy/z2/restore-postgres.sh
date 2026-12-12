#!/usr/bin/env bash
set -Eeuo pipefail
IFS=$'\n\t'

usage() {
  printf 'usage: CONFIRM_ISOLATED_RESTORE=YES %s <dump> <isolated-container> <new-database>\n' "$0" >&2
}

if [[ $# -ne 3 ]]; then
  usage
  exit 2
fi

if [[ ${EUID} -ne 0 ]]; then
  printf 'restore helper must run as root\n' >&2
  exit 1
fi

if [[ ${CONFIRM_ISOLATED_RESTORE:-} != YES ]]; then
  printf 'set CONFIRM_ISOLATED_RESTORE=YES after confirming the target is isolated\n' >&2
  exit 1
fi

dump_path=$(readlink -f -- "$1")
container_name=$2
database_name=$3

case "${dump_path}" in
  /var/backups/regyre/*.dump) ;;
  *)
    printf 'dump must be inside /var/backups/regyre\n' >&2
    exit 1
    ;;
esac

if [[ ! -f ${dump_path} || ! -f ${dump_path}.sha256 ]]; then
  printf 'dump and checksum file are required\n' >&2
  exit 1
fi

if [[ ${container_name} == regyre-postgres ]]; then
  printf 'production PostgreSQL container is not an isolated restore target\n' >&2
  exit 1
fi

if [[ ! ${container_name} =~ ^regyre-restore-[a-z0-9][a-z0-9-]*$ ]]; then
  printf 'isolated container name must start with regyre-restore-\n' >&2
  exit 1
fi

if [[ ${database_name} == regyre ]]; then
  printf 'production database name is not an isolated restore target\n' >&2
  exit 1
fi

if [[ ! ${database_name} =~ ^regyre_restore_[a-z0-9_]+$ ]]; then
  printf 'new database name must start with regyre_restore_\n' >&2
  exit 1
fi

expected_checksum=$(awk 'NR == 1 {print $1}' "${dump_path}.sha256")
actual_checksum=$(sha256sum "${dump_path}" | awk '{print $1}')
if [[ -z ${expected_checksum} || ${expected_checksum} != "${actual_checksum}" ]]; then
  printf 'backup checksum verification failed\n' >&2
  exit 1
fi

if [[ $(docker inspect --format '{{.State.Running}}' "${container_name}") != true ]]; then
  printf 'isolated restore container is not running\n' >&2
  exit 1
fi

docker exec "${container_name}" \
  pg_isready --username=postgres --dbname=postgres >/dev/null

database_exists=$(
  docker exec "${container_name}" \
    psql \
    --username=postgres \
    --dbname=postgres \
    --tuples-only \
    --no-align \
    --command="SELECT 1 FROM pg_database WHERE datname = '${database_name}'"
)
if [[ ${database_exists} == 1 ]]; then
  printf 'target database already exists: %s\n' "${database_name}" >&2
  exit 1
fi

docker exec "${container_name}" \
  createdb --username=postgres "${database_name}"

docker exec -i "${container_name}" \
  pg_restore \
  --username=postgres \
  --dbname="${database_name}" \
  --exit-on-error \
  --single-transaction \
  --no-owner \
  --no-acl <"${dump_path}"

docker exec "${container_name}" \
  psql \
  --username=postgres \
  --dbname="${database_name}" \
  --command="
    SELECT 'books' AS relation, count(*) AS rows FROM books
    UNION ALL
    SELECT 'branches', count(*) FROM branches
    UNION ALL
    SELECT 'events', count(*) FROM events
    UNION ALL
    SELECT 'causal_edges', count(*) FROM causal_edges
    ORDER BY relation;"

printf 'restored_database=%s\ncontainer=%s\ndump=%s\n' \
  "${database_name}" "${container_name}" "${dump_path}"
