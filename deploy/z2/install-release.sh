#!/usr/bin/env bash
set -Eeuo pipefail
IFS=$'\n\t'

usage() {
  printf 'usage: %s --sha <full-git-sha> --binary <linux-amd64-regyre-binary>\n' "$0" >&2
}

sha=
binary=
while [[ $# -gt 0 ]]; do
  case "$1" in
    --sha)
      [[ $# -ge 2 ]] || { usage; exit 2; }
      sha=$2
      shift 2
      ;;
    --binary)
      [[ $# -ge 2 ]] || { usage; exit 2; }
      binary=$2
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      usage
      exit 2
      ;;
  esac
done

if [[ ${EUID} -ne 0 ]]; then
  printf 'install-release.sh must run as root\n' >&2
  exit 1
fi

if [[ ! ${sha} =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]]; then
  printf 'sha must be a full 40- or 64-character lowercase Git commit SHA\n' >&2
  exit 1
fi

if [[ -z ${binary} || ! -f ${binary} ]]; then
  printf 'binary does not exist: %s\n' "${binary}" >&2
  exit 1
fi

if ! command -v docker >/dev/null; then
  printf 'docker is required\n' >&2
  exit 1
fi

if ! docker image inspect postgres:17-alpine >/dev/null; then
  printf 'local image is required: postgres:17-alpine\n' >&2
  exit 1
fi

if ! docker image inspect cloudflare/cloudflared:latest >/dev/null; then
  printf 'local image is required: cloudflare/cloudflared:latest\n' >&2
  exit 1
fi

cloudflared_user=$(docker image inspect cloudflare/cloudflared:latest --format '{{json .Config.User}}' | tr -d '"')
if [[ ${cloudflared_user} != 65532:65532 ]]; then
  printf 'cloudflared image user must be 65532:65532, got: %s\n' "${cloudflared_user}" >&2
  exit 1
fi

script_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
for required in \
  "${script_dir}/compose.yaml" \
  "${script_dir}/backup-postgres.sh" \
  "${script_dir}/restore-postgres.sh" \
  "${script_dir}/systemd/regyre-compose.service" \
  "${script_dir}/systemd/regyre.service" \
  "${script_dir}/systemd/regyre-backup.service" \
  "${script_dir}/systemd/regyre-backup.timer"; do
  if [[ ! -f ${required} ]]; then
    printf 'required deployment file is missing: %s\n' "${required}" >&2
    exit 1
  fi
done

if ! getent group regyre >/dev/null; then
  groupadd --system regyre
fi
if ! getent passwd regyre >/dev/null; then
  useradd \
    --system \
    --gid regyre \
    --home-dir /nonexistent \
    --no-create-home \
    --shell /usr/sbin/nologin \
    regyre
fi

install -d -m 0750 -o root -g root /etc/regyre
install -d -m 0700 -o root -g root /etc/regyre/secrets
install -d -m 0750 -o root -g root /etc/regyre/examples
install -d -m 0755 -o root -g root /opt/regyre
install -d -m 0755 -o root -g root /opt/regyre/versions
install -d -m 0700 -o root -g root /var/backups/regyre

release_dir="/opt/regyre/versions/${sha}"
if [[ -e ${release_dir} ]]; then
  printf 'release already exists: %s\n' "${release_dir}" >&2
  exit 1
fi

tmp_release=$(mktemp -d "/opt/regyre/versions/.${sha}.XXXXXX")
cleanup() {
  if [[ -n ${tmp_release:-} && -d ${tmp_release} ]]; then
    case "${tmp_release}" in
      /opt/regyre/versions/.${sha}.*) rm -rf -- "${tmp_release}" ;;
      *) printf 'refusing to remove unexpected temporary path: %s\n' "${tmp_release}" >&2 ;;
    esac
  fi
}
trap cleanup EXIT

install -m 0755 -o root -g root "${binary}" "${tmp_release}/regyre"
install -m 0644 -o root -g root "${script_dir}/compose.yaml" "${tmp_release}/compose.yaml"
install -m 0750 -o root -g root "${script_dir}/backup-postgres.sh" "${tmp_release}/backup-postgres.sh"
install -m 0750 -o root -g root "${script_dir}/restore-postgres.sh" "${tmp_release}/restore-postgres.sh"
chmod 0755 "${tmp_release}"

binary_sha256=$(sha256sum "${tmp_release}/regyre" | awk '{print $1}')
cat >"${tmp_release}/RELEASE" <<EOF
git_sha=${sha}
binary_sha256=${binary_sha256}
installed_at_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)
EOF
chmod 0644 "${tmp_release}/RELEASE"

mv -- "${tmp_release}" "${release_dir}"
tmp_release=

ln -sfn "versions/${sha}" /opt/regyre/current.next
mv -Tf -- /opt/regyre/current.next /opt/regyre/current

install -m 0644 -o root -g root "${script_dir}/systemd/regyre-compose.service" /etc/systemd/system/regyre-compose.service
install -m 0644 -o root -g root "${script_dir}/systemd/regyre.service" /etc/systemd/system/regyre.service
install -m 0644 -o root -g root "${script_dir}/systemd/regyre-backup.service" /etc/systemd/system/regyre-backup.service
install -m 0644 -o root -g root "${script_dir}/systemd/regyre-backup.timer" /etc/systemd/system/regyre-backup.timer

install -m 0600 -o root -g root "${script_dir}/examples/regyre.env.example" /etc/regyre/examples/regyre.env.example
install -m 0600 -o root -g root "${script_dir}/examples/secrets/postgres_password" /etc/regyre/examples/postgres_password.example
install -m 0600 -o root -g root "${script_dir}/examples/secrets/cloudflared_token" /etc/regyre/examples/cloudflared_token.example

systemctl daemon-reload

printf 'release=%s\ncurrent=%s\n' "${release_dir}" "$(readlink -f /opt/regyre/current)"
printf 'configure /etc/regyre/regyre.env and /etc/regyre/secrets before enabling services\n'
