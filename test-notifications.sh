#!/usr/bin/env bash
# Send sample notifications to see the stack.
#   ./test-notifications.sh            send to the current session
#   ./test-notifications.sh --nested   start a nested GNOME Shell window (needs mutter-dev-bin)
#                                      and send them there: test JS changes without logging out
set -euo pipefail

# An empty icon means "send only the app name": the extension must find the installed app's
# icon by itself, whether it came as a deb, snap, flatpak or AppImage.
send_all() {
    while IFS='|' read -r app icon title body; do
        notify-send -a "$app" ${icon:+-i "$icon"} "$title" "$(printf '%b' "$body")"   # \n in the body = newline
        sleep 0.5
    done <<'EOF'
Microsoft Teams|chat-message-new-symbolic|Maria in «QA team»|The call moves to 15:30, same link. Please look at the regression report before the meeting, especially the payments section.
Outlook|mail-message-new|Sprint review and next quarter planning|Tomorrow at 11:00, meeting room 2. Agenda: sprint results, new cart demo, tech debt in the catalog module.
Telegram|org.telegram.desktop|Alex|Hi! Please take a look at the PR when you have a minute.
Slack|chat-message-new-symbolic|#dev|Deployment to QA finished
Bambu Studio||Print finished|Benchy.3mf on X1 Carbon: 1 h 12 min, 14.8 g of PLA Basic.
Bambu Studio||Print paused: filament runout|AMS slot 2 (PETG HF Black) is empty. Load filament and resume the print.
OrcaSlicer||Slicing finished|Bracket_v3.3mf: 2 h 05 min, 31.2 g of PETG. Ready to send to the printer.
Google Chrome|google-chrome|VCST QA|teams.cloud.microsoft\n\nElena: the site address before this text is removed by the extension
Google Chrome|google-chrome|Daily standup in 5 minutes|outlook.office.com\n\nTeams meeting, 10:00. Shows the Outlook web app icon if it is installed
Software Update|system-software-update|Updates available|12 packages can be updated
EOF
}

if [[ "${1:-}" == "--nested" ]]; then
    if ! gnome-shell --help 2>&1 | grep -q -- '--devkit'; then
        echo "This GNOME Shell has no --devkit; install mutter-dev-bin (sudo apt install mutter-dev-bin)." >&2
        exit 1
    fi
    export -f send_all
    exec dbus-run-session -- bash -c '
        MUTTER_DEBUG_DUMMY_MODE_SPECS=1600x900 gnome-shell --devkit --wayland &
        sleep 8
        send_all
        wait'
fi

send_all
