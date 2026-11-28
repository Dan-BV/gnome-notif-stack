#!/usr/bin/env bash
# Install (or update) the Notification Stack GNOME Shell extension for the current user.
set -euo pipefail

UUID="notif-stack@dan-bv"
LEGACY_UUIDS=("notif-style@local")   # earlier local builds of this extension
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$UUID"
EXT_ROOT="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions"
DEST="$EXT_ROOT/$UUID"

if ! command -v gnome-extensions >/dev/null; then
    echo "gnome-extensions not found: is this a GNOME session?" >&2
    exit 1
fi

shell_version="$(gnome-shell --version 2>/dev/null | grep -oE '[0-9]+' | head -1 || true)"
if [[ -n "$shell_version" ]] && ! grep -q "\"$shell_version\"" "$SRC_DIR/metadata.json"; then
    echo "Warning: GNOME Shell $shell_version is not listed in metadata.json (shell-version)." >&2
    echo "         The extension was built for GNOME 50; it may still work. Add your version there to try." >&2
fi

# Remove earlier local builds so two copies never fight over the notification banners.
for old in "${LEGACY_UUIDS[@]}"; do
    if [[ -d "$EXT_ROOT/$old" ]]; then
        echo "Removing old build: $old"
        gnome-extensions disable "$old" 2>/dev/null || true
        rm -rf "${EXT_ROOT:?}/$old"
    fi
done

mkdir -p "$DEST"
cp "$SRC_DIR/metadata.json" "$SRC_DIR/extension.js" "$SRC_DIR/stylesheet.css" "$DEST/"
echo "Installed to $DEST"

# Enabling works by uuid even before the shell has loaded the extension.
if gnome-extensions enable "$UUID" 2>/dev/null; then
    echo "Enabled $UUID"
else
    gsettings set org.gnome.shell enabled-extensions \
        "$(python3 - "$UUID" <<'PY'
import ast, subprocess, sys
cur = subprocess.run(['gsettings', 'get', 'org.gnome.shell', 'enabled-extensions'],
                     capture_output=True, text=True).stdout.strip()
lst = ast.literal_eval(cur.replace('@as ', '')) if cur else []
if sys.argv[1] not in lst:
    lst.append(sys.argv[1])
print(str(lst))
PY
)"
    echo "Enabled $UUID (via gsettings)"
fi

cat <<'EOF'

Done. On Wayland GNOME Shell loads new extension code only at login:
  log out and log back in, then try:  ./test-notifications.sh
CSS-only changes apply without logging out:
  gnome-extensions disable notif-stack@dan-bv; sleep 2; gnome-extensions enable notif-stack@dan-bv
EOF
