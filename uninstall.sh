#!/usr/bin/env bash
# Remove the Notification Stack extension; GNOME's own banners come back after the next login.
set -euo pipefail

UUID="notif-stack@dan-bv"
EXT_ROOT="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions"

gnome-extensions disable "$UUID" 2>/dev/null || true
rm -rf "${EXT_ROOT:?}/$UUID"
echo "Removed $UUID. Log out and back in to finish."
