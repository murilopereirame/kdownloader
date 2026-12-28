#!/bin/sh
# Docker creates mounted folders as root, so take them over and then drop root.
set -e
if [ "$(id -u)" = 0 ]; then
  uid="${PUID:-1000}"
  gid="${PGID:-1000}"
  chown "$uid:$gid" /data /downloads 2>/dev/null || true
  exec setpriv --reuid "$uid" --regid "$gid" --clear-groups "$@"
fi
exec "$@"
