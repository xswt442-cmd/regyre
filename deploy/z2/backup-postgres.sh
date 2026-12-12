#!/usr/bin/env bash
set -Eeuo pipefail
IFS=$'\n\t'

readonly backup_dir=/var/backups/regyre
readonly container_name=regyre-postgres
readonly lock_file=/run/regyre/backup.lock

if [[ ${EUID} -ne 0 ]]; then
  printf 'regyre backup must run as root\n' >&2
  exit 1
fi

install -d -m 0700 -o root -g root "${backup_dir}"
install -d -m 0750 -o root -g root "$(dirname "${lock_file}")"

exec 9>"${lock_file}"
if ! flock -n 9; then
  printf 'another regyre backup is already running\n' >&2
  exit 1
fi

docker exec --user postgres "${container_name}" \
  pg_isready --username=regyre --dbname=regyre >/dev/null

timestamp=$(date -u +%Y%m%dT%H%M%SZ)
dump_path="${backup_dir}/regyre-${timestamp}.dump"
checksum_path="${dump_path}.sha256"
tmp_path="${backup_dir}/.regyre-${timestamp}.dump.tmp"

if [[ -e ${dump_path} || -e ${checksum_path} ]]; then
  printf 'backup already exists for timestamp %s\n' "${timestamp}" >&2
  exit 1
fi

cleanup() {
  rm -f -- "${tmp_path}"
}
trap cleanup EXIT

docker exec --user postgres "${container_name}" \
  pg_dump \
  --username=regyre \
  --dbname=regyre \
  --format=custom \
  --no-owner \
  --no-acl >"${tmp_path}"

if [[ ! -s ${tmp_path} ]]; then
  printf 'pg_dump produced an empty archive\n' >&2
  exit 1
fi

mv -- "${tmp_path}" "${dump_path}"
chmod 0600 "${dump_path}"
sha256sum "${dump_path}" >"${checksum_path}"
chmod 0600 "${checksum_path}"

trap - EXIT
printf 'backup=%s\nchecksum=%s\n' "${dump_path}" "${checksum_path}"
