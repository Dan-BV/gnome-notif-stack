#!/usr/bin/env bash
# Send sample notifications to see the stack.
#   ./test-notifications.sh            send to the current session
#   ./test-notifications.sh --nested   start a nested GNOME Shell window (needs mutter-dev-bin)
#                                      and send them there: test JS changes without logging out
set -euo pipefail

# Icon of an installed app, taken from its .desktop file (falls back to a theme icon).
app_icon() {
    local desktop="$1" fallback="$2" f
    for f in "${XDG_DATA_HOME:-$HOME/.local/share}/applications/$desktop" "/usr/share/applications/$desktop"; do
        if [[ -f "$f" ]]; then
            grep -m1 '^Icon=' "$f" | cut -d= -f2- && return
        fi
    done
    echo "$fallback"
}

send_all() {
    local bambu_icon
    bambu_icon="$(app_icon bambustudio.desktop printer)"
    while IFS='|' read -r app icon title body; do
        [[ "$icon" == "@BAMBU_ICON@" ]] && icon="$bambu_icon"
        notify-send -a "$app" -i "$icon" "$title" "$body"
        sleep 0.5
    done <<'EOF'
Microsoft Teams|chat-message-new-symbolic|Maria in «QA team»|The call moves to 15:30, same link. Please look at the regression report before the meeting, especially the payments section.
Outlook|mail-message-new|Sprint review and next quarter planning|Tomorrow at 11:00, meeting room 2. Agenda: sprint results, new cart demo, tech debt in the catalog module.
Telegram|org.telegram.desktop|Alex|Hi! Please take a look at the PR when you have a minute.
Slack|chat-message-new-symbolic|#dev|Deployment to QA finished
Bambu Studio|@BAMBU_ICON@|Print finished|Benchy.3mf on X1 Carbon: 1 h 12 min, 14.8 g of PLA Basic.
Bambu Studio|@BAMBU_ICON@|Print paused: filament runout|AMS slot 2 (PETG HF Black) is empty. Load filament and resume the print.
Google Chrome|google-chrome|mail.google.com|New message from the QA team
Software Update|system-software-update|Updates available|12 packages can be updated
EOF
}

if [[ "${1:-}" == "--nested" ]]; then
    if ! gnome-shell --help 2>&1 | grep -q -- '--devkit'; then
        echo "This GNOME Shell has no --devkit; install mutter-dev-bin (sudo apt install mutter-dev-bin)." >&2
        exit 1
    fi
    export -f send_all app_icon
    exec dbus-run-session -- bash -c '
        MUTTER_DEBUG_DUMMY_MODE_SPECS=1600x900 gnome-shell --devkit --wayland &
        sleep 8
        send_all
        wait'
fi

send_all
