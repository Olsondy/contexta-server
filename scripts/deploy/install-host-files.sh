#!/usr/bin/env bash
set -euo pipefail

if [[ "$(id -u)" != 0 ]]; then
  printf 'Run this one-time installer as root.\n' >&2
  exit 1
fi
if ! id contexta >/dev/null 2>&1; then
  printf 'Create the dedicated contexta Linux user before running this installer.\n' >&2
  exit 1
fi

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CONTEXTA_HOME="$(getent passwd contexta | cut -d: -f6)"
CONTEXTA_UID="$(id -u contexta)"
CONTEXTA_GID="$(id -g contexta)"

install -d -m 755 /opt/contexta/deploy
install -d -m 755 /opt/contexta/deploy/compose /opt/contexta/deploy/scripts/deploy /opt/contexta/deploy/nginx
install -m 644 "$PROJECT_ROOT"/deploy/compose/*.yml /opt/contexta/deploy/compose/
install -m 644 "$PROJECT_ROOT"/deploy/nginx/{404.html,503.html,maintenance.json} /opt/contexta/deploy/nginx/
install -m 755 "$PROJECT_ROOT"/scripts/deploy/*.sh /opt/contexta/deploy/scripts/deploy/
install -m 755 "$PROJECT_ROOT"/scripts/deploy/*.py /opt/contexta/deploy/scripts/deploy/

install -d -m 750 -o contexta -g "$CONTEXTA_GID" /etc/contexta
install -d -m 700 -o contexta -g "$CONTEXTA_GID" \
  /etc/contexta/infra \
  /etc/contexta/infra/postgres \
  /etc/contexta/infra/garage \
  /etc/contexta/staging \
  /etc/contexta/production \
  /etc/contexta/backup

install -d -m 755 -o contexta -g "$CONTEXTA_GID" \
  /srv/contexta /srv/contexta/state /srv/contexta/state/storage
install -d -m 700 -o contexta -g "$CONTEXTA_GID" \
  /srv/contexta/incoming \
  /srv/contexta/releases

install -d -m 700 -o contexta -g "$CONTEXTA_GID" "$CONTEXTA_HOME/.config/systemd/user"
install -m 644 -o contexta -g "$CONTEXTA_GID" \
  "$PROJECT_ROOT"/deploy/systemd/contexta-{infra,staging,production}.service \
  "$PROJECT_ROOT"/deploy/systemd/contexta-storage-maintenance.{service,timer} \
  "$PROJECT_ROOT"/deploy/systemd/contexta-learner-closures@.{service,timer} \
  "$PROJECT_ROOT"/deploy/systemd/contexta-learner-retention@.{service,timer} \
  "$PROJECT_ROOT"/deploy/systemd/contexta-offsite-backup.{service,timer} \
  "$CONTEXTA_HOME/.config/systemd/user/"

install -m 644 "$PROJECT_ROOT"/deploy/systemd/contexta-storage-capacity.{service,timer} \
  /etc/systemd/system/
install -d -m 755 /etc/systemd/system/var-lib-containers-storage-overlay.mount.d
install -m 644 "$PROJECT_ROOT/deploy/systemd/var-lib-containers-storage-overlay.mount.d/contexta-quiet.conf" \
  /etc/systemd/system/var-lib-containers-storage-overlay.mount.d/contexta-quiet.conf

install -d -m 755 /etc/systemd/journald.conf.d
install -m 644 "$PROJECT_ROOT/deploy/journald/contexta.conf" \
  /etc/systemd/journald.conf.d/contexta.conf
install -m 644 "$PROJECT_ROOT/deploy/logrotate/contexta-nginx" \
  /etc/logrotate.d/contexta-nginx

install -d -m 755 /var/www/certbot /etc/letsencrypt/renewal-hooks/deploy
install -m 755 "$PROJECT_ROOT/deploy/certbot/contexta-nginx-reload" \
  /etc/letsencrypt/renewal-hooks/deploy/contexta-nginx-reload

loginctl enable-linger contexta
systemctl daemon-reload
# journald only reads its drop-ins at startup.
systemctl restart systemd-journald
systemctl enable --now contexta-storage-capacity.timer

if [[ -d "/run/user/$CONTEXTA_UID" ]]; then
  runuser -u contexta -- env "XDG_RUNTIME_DIR=/run/user/$CONTEXTA_UID" systemctl --user daemon-reload
  runuser -u contexta -- env "XDG_RUNTIME_DIR=/run/user/$CONTEXTA_UID" \
    systemctl --user enable --now contexta-storage-maintenance.timer
  if [[ -s /etc/contexta/backup/offsite.env ]]; then
    runuser -u contexta -- env "XDG_RUNTIME_DIR=/run/user/$CONTEXTA_UID" \
      systemctl --user enable --now contexta-offsite-backup.timer
  fi
fi

printf 'Host files installed. This script did not alter SSH, firewall, DNS, Nginx sites, or issue certificates.\n'
printf 'Copy the reviewed templates from deploy/env/, deploy/host/ and deploy/garage/ into /etc/contexta, then run initialize-host.sh as contexta.\n'
