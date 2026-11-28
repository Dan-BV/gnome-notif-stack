#!/usr/bin/env bash
# Send sample notifications to see the stack.
#   ./test-notifications.sh            send to the current session
#   ./test-notifications.sh --nested   start a nested GNOME Shell window (needs mutter-dev-bin)
#                                      and send them there: test JS changes without logging out
set -euo pipefail

send_all() {
    while IFS='|' read -r app icon title body; do
        notify-send -a "$app" -i "$icon" "$title" "$body"
        sleep 0.5
    done <<'EOF'
Microsoft Teams|chat-message-new-symbolic|Maria in «QA team»|The call moves to 15:30, same link. Please look at the regression report before the meeting, especially the payments section.
Outlook|mail-message-new|Sprint review and next quarter planning|Tomorrow at 11:00, meeting room 2. Agenda: sprint results, new cart demo, tech debt in the catalog module.
Telegram|org.telegram.desktop|Alex|Hi! Please take a look at the PR when you have a minute.
Slack|chat-message-new-symbolic|#dev|Deployment to QA finished
Bamboo|dialog-error-symbolic|Build failed: WEB-MAIN #1482|3 tests failed in CheckoutTests. Triggered by a commit to develop: "Fix discount rounding for B2B carts".
Bamboo|emblem-ok-symbolic|Build successful: WEB-MAIN #1483|All 1284 tests passed. Deployed to the QA environment.
Google Chrome|google-chrome|mail.google.com|New message from the QA team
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
