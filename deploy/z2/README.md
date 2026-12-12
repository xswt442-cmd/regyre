# regyre z2 deployment

This directory contains portable native-systemd and Docker Compose deployment assets for one regyre host. The application listens only on `127.0.0.1:8082`. PostgreSQL is published only on `127.0.0.1:55434`. Cloudflared uses host networking so it can reach the loopback application.

The Compose services and named volume are `regyre-postgres`, `regyre-cloudflared`, and `regyre-postgres-data`. The Compose project and systemd units use only the `regyre` namespace.

## Files and paths

| Repository file | Installed path |
| --- | --- |
| `compose.yaml` | `/opt/regyre/versions/<sha>/compose.yaml` |
| `backup-postgres.sh` | `/opt/regyre/versions/<sha>/backup-postgres.sh` |
| `restore-postgres.sh` | `/opt/regyre/versions/<sha>/restore-postgres.sh` |
| `systemd/regyre-compose.service` | `/etc/systemd/system/regyre-compose.service` |
| `systemd/regyre.service` | `/etc/systemd/system/regyre.service` |
| `systemd/regyre-backup.service` | `/etc/systemd/system/regyre-backup.service` |
| `systemd/regyre-backup.timer` | `/etc/systemd/system/regyre-backup.timer` |

Runtime paths are:

| Path | Owner and mode | Purpose |
| --- | --- | --- |
| `/opt/regyre/versions/<sha>/regyre` | `root:root 0755` | Cross-compiled Go candidate |
| `/opt/regyre/current` | `root:root` symlink | Active release |
| `/etc/regyre/regyre.env` | `root:root 0600` | Go runtime configuration |
| `/etc/regyre/secrets` | `root:root 0700` | Protected secret directory |
| `/etc/regyre/secrets/postgres_password` | `root:root 0600` | PostgreSQL password file |
| `/etc/regyre/secrets/cloudflared_token` | `65532:65532 0400` | Cloudflare Tunnel token file |
| `/var/backups/regyre` | `root:root 0700` | PostgreSQL backups and checksums |

Compose file-backed secrets are host bind mounts, so the host file ownership and mode are authoritative. PostgreSQL reads its `root:root 0600` password file during container initialization. Cloudflared runs as `65532:65532` and reads its owner-only `0400` token file. The cloudflared container publishes no ports and uses host networking only to reach `127.0.0.1:8082`. The PostgreSQL container publishes only `127.0.0.1:55434`.

The Docker volume `regyre-postgres-data` stores PostgreSQL data. Docker manages the volume under its own data root.

## Build a candidate

Build from the reviewed commit and record the full Git SHA. Both SHA-1 and SHA-256 repositories are supported.

```sh
sha=$(git rev-parse HEAD)
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 \
  go build -buildvcs=true -trimpath -ldflags="-s -w -buildid=" \
  -o "/tmp/regyre-${sha}" ./cmd/regyre
```

Verify the binary and recorded revision before transfer:

```sh
go version -m "/tmp/regyre-${sha}"
sha256sum "/tmp/regyre-${sha}"
```

## Install

Run the installer as root on the target. It creates the dedicated `regyre` system account, installs a new immutable release, atomically switches `current`, installs the systemd units, and reloads systemd. It does not enable or start services and does not create real secrets.

The installer also verifies that both pinned local images exist and that the cloudflared image user is exactly `65532:65532`. The token-file option requires cloudflared 2025.4.0 or later. Inspect the target image before installation:

```sh
docker image inspect cloudflare/cloudflared:latest \
  --format 'id={{.Id}} created={{.Created}} user={{json .Config.User}}'
```

```sh
sudo ./install-release.sh --sha "$sha" --binary "/tmp/regyre-${sha}"
```

Create the protected configuration files:

```sh
sudo install -m 0600 -o root -g root /dev/null /etc/regyre/regyre.env
sudo install -m 0600 -o root -g root /dev/null /etc/regyre/secrets/postgres_password
sudo install -m 0600 -o root -g root /dev/null /etc/regyre/secrets/cloudflared_token
sudoedit /etc/regyre/regyre.env
sudoedit /etc/regyre/secrets/postgres_password
sudoedit /etc/regyre/secrets/cloudflared_token
sudo chown root:root /etc/regyre/secrets/postgres_password
sudo chmod 0600 /etc/regyre/secrets/postgres_password
sudo chown 65532:65532 /etc/regyre/secrets/cloudflared_token
sudo chmod 0400 /etc/regyre/secrets/cloudflared_token
```

Use the files under `examples/` as templates. The PostgreSQL password file and the password embedded in `DATABASE_URL` must contain the same value. Generate independent random values for the database password and gateway secret. Keep the Cloudflare Tunnel token only in its token file.

Validate paths and modes without printing file contents:

```sh
sudo stat -c '%a %U:%G %n' \
  /etc/regyre/secrets \
  /etc/regyre/regyre.env \
  /etc/regyre/secrets/postgres_password \
  /etc/regyre/secrets/cloudflared_token \
  /var/backups/regyre
sudo env REGYRE_SECRETS_DIR=/etc/regyre/secrets \
  docker --config /etc/regyre/docker compose --file /opt/regyre/current/compose.yaml config --quiet
```

Enable the project units after the Cloudflare Tunnel and Access configuration has been reviewed:

```sh
sudo systemctl enable --now regyre-compose.service
sudo systemctl enable --now regyre.service
sudo systemctl enable --now regyre-backup.timer
```

`regyre-compose.service` uses `/etc/regyre/docker` as its Docker configuration. If Compose is installed only in an operator's home directory, verify its binary against the publisher's checksum and install a root-owned copy under the project configuration.

```sh
sudo install -d -m 0700 /etc/regyre/docker/cli-plugins
sudo install -m 0755 /path/to/verified/docker-compose /etc/regyre/docker/cli-plugins/docker-compose
sudo docker --config /etc/regyre/docker compose version
```

The unit runs `docker compose up --wait --wait-timeout 120`. It reaches active state only after PostgreSQL reports healthy. The application starts afterward and limits repeated failed starts.

Check only this project:

```sh
sudo systemctl status regyre-compose.service regyre.service regyre-backup.timer
sudo journalctl --unit regyre-compose.service --unit regyre.service
sudo docker --config /etc/regyre/docker compose --file /opt/regyre/current/compose.yaml ps
sudo ss -lntp | grep -E '127\.0\.0\.1:(8082|55434)'
```

## Upgrade and rollback

Create a backup before installing a new release:

```sh
sudo systemctl start regyre-backup.service
sudo find /var/backups/regyre -maxdepth 1 -type f -name 'regyre-*.dump*' -printf '%TY-%Tm-%Td %TH:%TM %s %p\n'
```

Install the new release, stop only the application, run its migration entry point, and start it again:

```sh
sudo ./install-release.sh --sha "$new_sha" --binary "/tmp/regyre-${new_sha}"
sudo systemctl stop regyre.service
sudo systemd-run --wait --pipe \
  --property=User=regyre \
  --property=Group=regyre \
  --property=EnvironmentFile=/etc/regyre/regyre.env \
  /opt/regyre/current/regyre migrate
sudo systemctl start regyre.service
```

The previous release remains under `/opt/regyre/versions`. Roll back by switching `current` and restarting only the application:

```sh
sudo ln -sfn "/opt/regyre/versions/$previous_sha" /opt/regyre/current
sudo systemctl restart regyre.service
```

## Backups

`regyre-backup.timer` runs daily at 03:15 local time with up to 15 minutes of randomized delay. `Persistent=true` runs a missed backup after boot. The service writes a PostgreSQL custom-format archive and a SHA-256 file under `/var/backups/regyre`.

Run a manual backup:

```sh
sudo systemctl start regyre-backup.service
sudo journalctl --unit regyre-backup.service --since today
```

Copy accepted backups to an operator-controlled off-host location. This deployment does not automate retention or off-host transfer.

## Restore verification

Restore only into a new, isolated database. The helper refuses the production container name, the production database name, existing target databases, missing checksum files, and missing explicit confirmation. It does not drop a database or remove a container.

Start a disposable PostgreSQL container for a database-only restore:

```sh
restore_id=$(date -u +%Y%m%d%H%M%S)
restore_container="regyre-restore-${restore_id}"
restore_database="regyre_restore_${restore_id}"
sudo docker run --detach \
  --name "$restore_container" \
  --network none \
  --pull never \
  --env POSTGRES_HOST_AUTH_METHOD=trust \
  postgres:17-alpine
```

Run the restore helper:

```sh
sudo CONFIRM_ISOLATED_RESTORE=YES \
  /opt/regyre/current/restore-postgres.sh \
  /var/backups/regyre/regyre-<timestamp>.dump \
  "$restore_container" \
  "$restore_database"
```

For application-level verification, use a separate disposable container with only loopback access, select an unused restore port, and run the current binary against the restored database on another unused local port:

```sh
app_restore_container="regyre-restore-app-${restore_id}"
app_restore_database="regyre_restore_app_${restore_id}"
sudo docker run --detach \
  --name "$app_restore_container" \
  --pull never \
  --publish 127.0.0.1:<restore-postgres-port>:5432 \
  --env POSTGRES_HOST_AUTH_METHOD=trust \
  postgres:17-alpine

sudo CONFIRM_ISOLATED_RESTORE=YES \
  /opt/regyre/current/restore-postgres.sh \
  /var/backups/regyre/regyre-<timestamp>.dump \
  "$app_restore_container" \
  "$app_restore_database"

sudo -u regyre env \
  REGYRE_MODE=local \
  REGYRE_ADDR=127.0.0.1:<restore-app-port> \
  DATABASE_URL="postgres://postgres@127.0.0.1:<restore-postgres-port>/${app_restore_database}?sslmode=disable" \
  /opt/regyre/current/regyre
```

Read the restored book, graph, and branch context through the application:

```sh
curl --fail "http://127.0.0.1:<restore-app-port>/api/books/<book-id>"
curl --fail "http://127.0.0.1:<restore-app-port>/api/books/<book-id>/graph"
curl --fail "http://127.0.0.1:<restore-app-port>/api/books/<book-id>/branches/<branch-id>/context"
```

Remove the disposable restore container only after recording the result:

```sh
sudo docker rm --force "$restore_container"
sudo docker rm --force "$app_restore_container"
```

The production container, production database, and production volume must never be selected as restore targets.
