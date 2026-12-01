#!/bin/sh
# Reapply host AmneziaWG config when panel agent atomically rewrites it.
CONF=/etc/amnezia/amneziawg/awg0.conf
LAST_MTIME=""
while true; do
  if [ -f "$CONF" ]; then
    MTIME=$(stat -c %Y "$CONF" 2>/dev/null)
    if [ "$MTIME" != "$LAST_MTIME" ] && [ -n "$LAST_MTIME" ]; then
      echo "[$(date -Is)] config changed, restarting awg0" >> /var/log/awg0-watch.log
      if command -v systemctl >/dev/null 2>&1; then
        systemctl restart awg0.service >> /var/log/awg0-watch.log 2>&1
      else
        awg-quick down awg0 >/dev/null 2>&1
        sleep 1
        awg-quick up awg0 >> /var/log/awg0-watch.log 2>&1
      fi
    fi
    LAST_MTIME="$MTIME"
  fi
  sleep 5
done
