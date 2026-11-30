// Notification Stack — GNOME Shell extension
// Compact notification banners stacked like on iPhone: a single banner hides after a few seconds,
// two or more form a stack that stays until you close it; hover to expand, scroll, "Close all".
// https://github.com/Dan-BV/gnome-notif-stack

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageList from 'resource:///org/gnome/shell/ui/messageList.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

// Known apps: regexp over the source title / app id -> CSS class (for per-app CSS, if wanted).
const APPS = [
    [/outlook/i, 'notif-app-outlook'],
    [/teams/i, 'notif-app-teams'],
    [/telegram/i, 'notif-app-telegram'],
    [/slack/i, 'notif-app-slack'],
    [/thunderbird|evolution|geary|mail/i, 'notif-app-mail'],
    [/chrome|chromium|firefox/i, 'notif-app-browser'],
    [/claude/i, 'notif-app-claude'],
    [/bambu/i, 'notif-app-bambu'],
    [/orca/i, 'notif-app-orca'],
];

// "Bambu Studio", "bambu-studio", "BambuStudio" -> "bambustudio"
const norm = text => (text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

const HIDE_WINDOW_READY = true; // no banner for GNOME's own '“Window” is ready' notices (they stay in the list)
const HIDE_SITE_ORIGIN = true;  // drop the site address Chromium browsers put before a web notification's text
const TIMEOUT_MS = 6000;   // how long a SINGLE banner stays; once 2+ form a stack, they stay until closed
const AWAY_MS = 5000;      // no keyboard/mouse input this long = you are away; banners wait for you
const MAX_KEPT = 30;       // safety cap; older ones still stay in the notification list
const ANIM_MS = 220;

// iPhone-like stack: the newest card in front, older ones peek out below it.
const PEEK_CARDS = 2;      // how many older cards peek out when collapsed
const PEEK_PX = 9;         // how much of each older card shows below the one in front
const PEEK_SCALE = 0.05;   // each older card is this much narrower
const GAP_PX = 4;          // gap between cards when the stack is expanded (hover)
const GUTTER_PX = 12;      // space on each side of the list; the scrollbar lives in the right one
const THUMB_PX = 5;        // scrollbar thickness
const THUMB_HIDE_MS = 900; // scrollbar fades out this long after scrolling stops
const COLLAPSE_DELAY_MS = 350; // pointer must be off the stack this long before it collapses

// Smooth scrolling (expanded list). Everything moves a target; the list eases towards it every frame.
const WHEEL_STEP_PX = 70;  // one wheel notch
const WHEEL_EASE = 0.14;   // wheel: share of the remaining distance covered per frame (lower = softer)
const TOUCH_PX = 22;       // touchpad: px per unit of scroll delta (lower = less sensitive)
const TOUCH_EASE = 0.35;   // touchpad: follows the fingers closely but without jitter
const FRICTION = 0.95;     // touchpad fling: velocity multiplier per frame (closer to 1 = longer glide)
const MAX_FLING = 30;      // px/frame cap for the fling
const MIN_VELOCITY = 0.2;  // px/frame below which the fling stops
// Where the stack sits on the target monitor.
const POSITION_V = 'top';    // 'top' | 'bottom' — the stack looks and works the same; at the bottom it is
                             // anchored to the bottom edge, so expanding pushes the list upwards
const POSITION_H = 'center'; // 'center' | 'left' | 'right'
const EDGE_PX = 8;           // distance from the screen edge (top/bottom and left/right)
const BTN_GAP = 6;           // gap between the list and "Close all"
const BOTTOM = POSITION_V === 'bottom';

// GNOME Shell's own notice when a window asks for attention (urgent hint), e.g. Telegram
// on a new message: title = app name, body = '"<window title>" is ready'.
// Comes from ui/windowAttentionHandler.js, whose source class is WindowAttentionSource.
const isWindowReady = notification =>
    notification.source?.constructor?.name === 'WindowAttentionSource';

// Chromium-based browsers (Chrome, Edge, Yandex, ...) start the text of a web notification with
// the site's address on its own line: "teams.cloud.microsoft\n\nElena: hi". We remember that
// address (to find the site's installed web app and its icon) and, with HIDE_SITE_ORIGIN, cut it:
// in a one-line banner it runs into the message. Only a bare host followed by a blank line counts.
const SITE_ORIGIN = /^\s*(?:<a [^>]*>)?((?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]{2,})(?::\d+)?(?:<\/a>)?[ \t]*\r?\n[ \t]*\r?\n\s*/u;
const BROWSERS = /chrom|edge|brave|vivaldi|opera|yandex/i;
const siteOrigins = new WeakMap(); // notification -> site host, e.g. "teams.cloud.microsoft"
const takeSiteOrigin = notification => {
    const body = notification.body;
    const source = notification.source;
    const sender = [source?.title, source?.app?.get_id?.()].filter(Boolean).join(' ');
    if (typeof body !== 'string' || !BROWSERS.test(sender))
        return;
    const match = body.match(SITE_ORIGIN);
    if (!match)
        return;
    siteOrigins.set(notification, match[1].toLowerCase());
    const rest = body.slice(match[0].length);
    if (HIDE_SITE_ORIGIN && rest.trim())
        notification.body = rest;
};

// Web apps a browser installed as desktop apps ("Install as app"): chrome-<id>-Default.desktop,
// msedge-<id>-Default.desktop, ... A site matches the web app whose name contains one of the
// site's distinctive host labels: teams.cloud.microsoft -> "Microsoft Teams (PWA)".
const WEB_APP_ID = /^(?:chrome|chromium|msedge|brave|vivaldi|opera|yandex)[-_]/i;
const GENERIC_LABELS = new Set(['www', 'com', 'net', 'org', 'cloud', 'microsoft', 'office', 'live',
    'google', 'web', 'app', 'apps', 'online']);


export default class NotifStyleExtension extends Extension {
    enable() {
        this._items = new Map(); // notification -> {msg, timeoutId, waiting, pinned}; insertion order = oldest first
        this._idleMonitor = global.backend.get_core_idle_monitor();
        this._activeWatchId = 0;
        this._expanded = false;
        this._collapseId = 0;
        if (this._thumbFadeId)
            GLib.source_remove(this._thumbFadeId);
        this._thumbFadeId = 0;
        this._scrollY = 0;
        this._velocity = 0;   // touchpad fling, px/frame
        this._target = null;  // where the list is gliding to
        this._ease = WHEEL_EASE;
        this._touchSamples = [];
        this._heights = [];
        this._total = 0;
        this._visible = 0;
        this._cardWidth = 0;
        this._reserve = 0;      // space kept for "Close all" under the cards (bottom position)
        this._layoutSerial = 0; // cancels a deferred shrink when the layout changes again

        // stack (BinLayout) = [content]
        // content (vertical) = [row, Close all]; row (horizontal) = [left gutter, cards, scrollbar track]
        this._stack = new St.Widget({
            name: 'notif-stack',
            layout_manager: new Clutter.BinLayout(),
            reactive: true,
            track_hover: true,
        });

        // content: fixed layout so paint order (button under the cards) is independent of position
        const content = new St.Widget({
            style_class: 'notif-stack',
            layout_manager: new Clutter.FixedLayout(),
        });
        this._stack.add_child(content);

        const row = new St.BoxLayout({orientation: Clutter.Orientation.HORIZONTAL});
        this._content = content;
        this._row = row;
        row.add_child(new St.Widget({width: GUTTER_PX}));
        // Cards live in a clipped area: collapsed it is one card tall (+ peeking edges),
        // expanded it is as tall as the list but never taller than the screen; the rest scrolls.
        this._cards = new St.Widget({
            layout_manager: new Clutter.FixedLayout(),
            clip_to_allocation: true,
        });
        row.add_child(this._cards);
        this._track = new St.Widget({
            width: GUTTER_PX,
            layout_manager: new Clutter.FixedLayout(),
        });
        row.add_child(this._track);
        this._thumb = new St.Widget({style_class: 'notif-scrollbar', visible: false});
        this._track.add_child(this._thumb);

        this._closeAll = new St.Button({
            style_class: 'notif-close-all button',
            label: 'Close all',
            can_focus: false,
            reactive: true,
            visible: false,
        });
        this._closeAll.connect('clicked', () => {
            for (const notification of [...this._items.keys()])
                notification.destroy(MessageTray.NotificationDestroyedReason.DISMISSED);
        });
        // Button first, cards row second: the row paints over the button,
        // so the button slides out from under the stack.
        content.add_child(this._closeAll);
        content.add_child(row);
        row.set_position(0, 0);
        this._closeAllShown = false;

        this._stack.connect('notify::hover', () => this._onHoverChanged());
        this._stack.connect('scroll-event', (_a, event) => this._onScroll(event));

        // Frame-synced ticker for inertial scrolling.
        this._ticker = new Clutter.Timeline({actor: this._stack, duration: 1000, repeat_count: -1});
        this._ticker.connect('new-frame', () => this._tick());

        Main.layoutManager.addTopChrome(this._stack);
        this._monitorsId = Main.layoutManager.connect('monitors-changed', () => this._layout(true));
        this._workareasId = global.display.connect('workareas-changed', () => this._layout(true));

        // Take over the banner queue: GNOME still decides WHAT gets a banner
        // (policy, urgency, Do Not Disturb), we decide HOW it is shown.
        const tray = Main.messageTray;
        tray._updateState = () => this._drainQueue(tray);
        this._drainQueue(tray);
    }

    disable() {
        this._disabling = true; // no relayout while tearing down
        if (this._collapseId)
            GLib.source_remove(this._collapseId);
        this._collapseId = 0;
        if (this._thumbFadeId)
            GLib.source_remove(this._thumbFadeId);
        this._thumbFadeId = 0;
        if (this._activeWatchId)
            this._idleMonitor.remove_watch(this._activeWatchId);
        this._activeWatchId = 0;
        const tray = Main.messageTray;
        delete tray._updateState; // back to the prototype implementation
        // Drop our cards first (timers, signal handlers), while everything they touch still exists.
        for (const notification of [...this._items.keys()])
            this._remove(notification, false);
        this._items = null;
        this._ticker.stop();
        this._ticker = null;
        if (this._appSysId)
            Shell.AppSystem.get_default().disconnect(this._appSysId);
        this._appSysId = 0;
        this._appIndex = null;
        Main.layoutManager.disconnect(this._monitorsId);
        global.display.disconnect(this._workareasId);
        Main.layoutManager.removeChrome(this._stack);
        this._stack.destroy();
        this._stack = null;
        this._disabling = false;
        tray._updateState();
    }

    // Banners go to a secondary monitor when one is connected, otherwise to the primary.
    _targetMonitor() {
        const lm = Main.layoutManager;
        return lm.monitors.find(m => m.index !== lm.primaryIndex) ?? lm.primaryMonitor;
    }

    _workArea() {
        const monitor = this._targetMonitor();
        return monitor ? Main.layoutManager.getWorkAreaForMonitor(monitor.index) : null;
    }

    // Position from known sizes only, so nothing jumps while scrolling or animating.
    _reposition() {
        const area = this._workArea();
        if (!area || !this._stack)
            return;
        const width = this._cardWidth + 2 * GUTTER_PX;
        let x = area.x + Math.floor((area.width - width) / 2);
        if (POSITION_H === 'left')
            x = area.x + EDGE_PX;
        else if (POSITION_H === 'right')
            x = area.x + area.width - width - EDGE_PX;
        const y = BOTTOM
            ? area.y + area.height - EDGE_PX - (this._cards.height + this._reserve)
            : area.y + EDGE_PX;
        this._stack.set_position(x, y);
    }

    _drainQueue(tray) {
        tray.visible = false;
        if (tray._bannerBlocked || !Main.layoutManager.primaryMonitor || !Main.sessionMode.hasNotifications)
            return; // keep the queue; GNOME calls _updateState again when unblocked

        const queue = tray._notificationQueue.filter(n => !n.acknowledged);
        tray._notificationQueue = [];
        if (queue.length)
            tray.emit('queue-changed');

        const limited = tray._busy || this._targetMonitor().inFullscreen;
        for (const notification of queue) {
            takeSiteOrigin(notification);
            if (HIDE_WINDOW_READY && isWindowReady(notification))
                continue; // GNOME's "window demands attention" notice: no text worth a banner
            if (limited && notification.urgency !== MessageTray.Urgency.CRITICAL && !notification.forFeedback)
                continue; // Do Not Disturb / fullscreen: list only, no banner
            this._show(notification);
        }
    }

    _show(notification) {
        const existing = this._items.get(notification);
        if (existing) { // updated notification (same id): bring to front, restart its timer
            this._items.delete(notification);
            this._items.set(notification, existing);
            this._cards.set_child_above_sibling(existing.msg, null);
            this._armTimeout(notification);
            this._layout();
            return;
        }

        const msg = new MessageList.NotificationMessage(notification);
        msg.can_focus = false;
        msg._header.expandButton.visible = false;
        msg.add_style_class_name('notification-banner');
        this._tag(msg);

        notification.acknowledged = true;
        notification.playSound();

        this._items.set(notification, {msg, timeoutId: 0, waiting: false, pinned: false});
        notification.connectObject(
            'destroy', () => this._remove(notification, false),
            'activated', () => this._remove(notification, true), this);

        this._cards.add_child(msg);
        this._cards.set_child_above_sibling(msg, null); // newest on top
        msg.set_pivot_point(0.5, 1); // older cards shrink towards their peeking bottom edge
        msg.set_position(0, 0);
        msg.opacity = 0;
        msg.translation_y = BOTTOM ? 14 : -14;
        msg.ease({translation_y: 0, duration: ANIM_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD});

        if (this._items.size >= 2)
            this._pinAll();   // a stack has formed: everything stays until you close it
        else
            this._armTimeout(notification);

        while (this._items.size > MAX_KEPT)
            this._remove(this._items.keys().next().value, false);

        this._layout();
    }

    // Pointer over the stack, by coordinates (robust while cards move under it).
    _pointerInStack() {
        if (!this._stack || !this._items.size)
            return false;
        const [px, py] = global.get_pointer();
        const [x, y] = this._stack.get_transformed_position();
        const [w, h] = this._stack.get_transformed_size();
        return px >= x && px < x + w && py >= y && py < y + h;
    }

    _onHoverChanged() {
        if (this._stack.hover) {
            if (this._collapseId) {
                GLib.source_remove(this._collapseId);
                this._collapseId = 0;
            }
            if (!this._expanded) {
                this._expanded = true;
                this._layout();
            }
            return;
        }
        if (this._collapseId)
            return;
        this._collapseId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, COLLAPSE_DELAY_MS, () => {
            this._collapseId = 0;
            if (this._pointerInStack())
                return GLib.SOURCE_REMOVE; // still on it (hover flicker while cards moved)
            this._expanded = false;
            this._layout();
            return GLib.SOURCE_REMOVE;
        });
    }

    _maxListHeight() {
        const area = this._workArea();
        if (!area)
            return 600;
        const [, btnHeight] = this._closeAll.get_preferred_height(-1);
        return Math.max(200, area.height - 4 - btnHeight - 24);
    }

    // ---- scrolling -------------------------------------------------------

    _onScroll(event) {
        if (!this._expanded || this._total <= this._visible)
            return Clutter.EVENT_PROPAGATE;
        const direction = event.get_scroll_direction();
        const sign = 1; // same scrolling in both positions
        if (direction === Clutter.ScrollDirection.UP || direction === Clutter.ScrollDirection.DOWN) {
            this._scrollBy(sign * (direction === Clutter.ScrollDirection.UP ? -1 : 1) * WHEEL_STEP_PX, WHEEL_EASE);
            return Clutter.EVENT_STOP;
        }
        if (direction !== Clutter.ScrollDirection.SMOOTH)
            return Clutter.EVENT_PROPAGATE;

        const [, dy] = event.get_scroll_delta();
        const source = event.get_scroll_source();
        const isWheel = source === Clutter.ScrollSource.WHEEL;
        if (isWheel) { // high-resolution mouse wheel: dy = 1 per notch (or fractions)
            this._scrollBy(sign * dy * WHEEL_STEP_PX, WHEEL_EASE);
            return Clutter.EVENT_STOP;
        }

        // Touchpad: follow the fingers; when they lift, fling with the measured speed.
        const now = event.get_time();
        if (event.get_scroll_finish_flags() !== Clutter.ScrollFinishFlags.NONE) {
            const recent = this._touchSamples.filter(sm => now - sm.t <= 100);
            const span = recent.length > 1 ? Math.max(1, recent[recent.length - 1].t - recent[0].t) : 0;
            const dist = recent.slice(1).reduce((a, sm) => a + sm.d, 0);
            const perFrame = span ? dist / span * 16.7 : 0;
            this._velocity = Math.max(-MAX_FLING, Math.min(MAX_FLING, perFrame));
            this._touchSamples = [];
            this._startTicker();
            return Clutter.EVENT_STOP;
        }
        const d = sign * dy * TOUCH_PX;
        this._touchSamples.push({t: now, d});
        if (this._touchSamples.length > 20)
            this._touchSamples.shift();
        this._velocity = 0;
        this._scrollBy(d, TOUCH_EASE);
        return Clutter.EVENT_STOP;
    }

    _scrollBy(delta, ease) {
        const max = Math.max(0, this._total - this._visible);
        this._ease = ease;
        this._target = Math.max(0, Math.min((this._target ?? this._scrollY) + delta, max));
        this._startTicker();
    }

    _startTicker() {
        if (!this._ticker.is_playing())
            this._ticker.start();
    }

    _tick() {
        if (!this._ticker)
            return;
        const max = Math.max(0, this._total - this._visible);
        if (Math.abs(this._velocity) >= MIN_VELOCITY) { // fling moves the target
            this._ease = TOUCH_EASE;
            const next = (this._target ?? this._scrollY) + this._velocity;
            this._target = Math.max(0, Math.min(next, max));
            this._velocity = this._target === next ? this._velocity * FRICTION : 0;
        } else {
            this._velocity = 0;
        }
        if (this._target === null) {
            this._ticker.stop();
            return;
        }
        const diff = this._target - this._scrollY;
        if (Math.abs(diff) < 0.5 && this._velocity === 0) {
            this._setScroll(this._target);
            this._target = null;
            this._ticker.stop();
            return;
        }
        this._setScroll(this._scrollY + diff * this._ease);
    }

    _setScroll(value) {
        const max = Math.max(0, this._total - this._visible);
        this._scrollY = Math.max(0, Math.min(value, max));
        this._placeExpanded(0);
        this._flashThumb();
    }

    // Overlay-style scrollbar: shows while the list moves, fades out shortly after it stops.
    _flashThumb() {
        if (!this._thumb.visible)
            return;
        if (this._thumbFadeId)
            GLib.source_remove(this._thumbFadeId);
        if (this._thumb.opacity < 255 && !this._thumb.get_transition('opacity'))
            this._thumb.ease({opacity: 255, duration: 120, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        this._thumbFadeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, THUMB_HIDE_MS, () => {
            this._thumbFadeId = 0;
            this._thumb.ease({opacity: 0, duration: 400, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            return GLib.SOURCE_REMOVE;
        });
    }

    _hideThumb() {
        if (this._thumbFadeId)
            GLib.source_remove(this._thumbFadeId);
        this._thumbFadeId = 0;
        this._thumb.remove_transition('opacity');
        this._thumb.opacity = 0;
        this._thumb.visible = false;
    }

    // ---- layout ----------------------------------------------------------

    _cardsNewestFirst() {
        return [...this._items.values()].map(i => i.msg).reverse();
    }

    _placeExpanded(duration) {
        const cards = this._cardsNewestFirst();
        const mode = Clutter.AnimationMode.EASE_OUT_QUAD;
        const H = this._visible;
        let yTop = -Math.round(this._scrollY);
        cards.forEach((card, k) => {
            const h = this._heights[k] ?? 0;
            const y = yTop;
            card.reactive = true;
            if (duration) {
                card.ease({y, scale_x: 1, scale_y: 1, opacity: 255, duration, mode});
            } else {
                card.remove_transition('y');
                card.set_position(0, y);
            }
            yTop += h + GAP_PX;
        });
        // scrollbar thumb in the right gutter (never over the cards); at the anchor end when scrollY = 0
        if (this._total > this._visible) {
            const thumbHeight = Math.max(24, Math.round(H * H / this._total));
            const thumbTop = Math.round((H - thumbHeight) * this._scrollY / (this._total - H));
            this._thumb.set_size(THUMB_PX, thumbHeight);
            this._thumb.set_position(Math.floor((GUTTER_PX - THUMB_PX) / 2), thumbTop);
            if (!this._thumb.visible) {   // list just became scrollable: hint it, then fade
                this._thumb.opacity = 0;
                this._thumb.visible = true;
                this._flashThumb();
            }
        } else if (this._thumb.visible) {
            this._hideThumb();
        }
    }

    // Right-aligned, below the list.
    _placeCloseAll() {
        const [, btnWidth] = this._closeAll.get_preferred_width(-1);
        const x = Math.max(0, GUTTER_PX + this._cardWidth - btnWidth);
        this._closeAll.set_position(x, this._cards.height + BTN_GAP);
    }

    _buttonReserve() {
        const [, btnHeight] = this._closeAll.get_preferred_height(-1);
        return btnHeight + BTN_GAP;
    }

    // "Close all" slides out from under the stack together with the cards, and hides back.
    _animateCloseAll(show, travel, duration) {
        const btn = this._closeAll;
        const mode = Clutter.AnimationMode.EASE_OUT_QUAD;
        const away = -1; // towards the cards (they are above the button)
        if (show) {
            if (this._closeAllShown)
                return;
            this._closeAllShown = true;
            btn.remove_all_transitions();
            btn.visible = true;
            this._placeCloseAll();
            if (!duration) {
                btn.translation_y = 0;
                btn.opacity = 255;
                return;
            }
            // start where the collapsed stack ends (hidden under the cards)
            // top: start where the collapsed stack ended; bottom: start tucked under the cards
            btn.translation_y = away * (BOTTOM ? this._buttonReserve() : Math.max(0, travel));
            btn.opacity = 0;
            btn.ease({translation_y: 0, opacity: 255, duration, mode});
            return;
        }
        if (!this._closeAllShown)
            return;
        this._closeAllShown = false;
        btn.remove_all_transitions();
        if (!duration) {
            btn.visible = false;
            return;
        }
        btn.ease({opacity: 0, translation_y: away * btn.height, duration: Math.round(duration / 2), mode,
            onComplete: () => {
                if (!this._closeAllShown)
                    btn.visible = false;
            }});
    }

    // Change the cards area height (and the space reserved for "Close all" below it).
    // Anchored at the bottom, the stack's top moves by the change in total height; shift every card
    // by the same amount so it stays put on screen, then the ease slides it to its new place.
    _setCardsHeight(newHeight, reserve) {
        const delta = BOTTOM ? (newHeight + reserve) - (this._cards.height + this._reserve) : 0;
        this._cards.height = newHeight;
        this._reserve = reserve;
        this._reposition();
        if (!delta)
            return;
        for (const card of this._cardsNewestFirst()) {
            const cur = card.y;
            card.remove_transition('y');
            card.y = cur + delta;
        }
    }

    // Collapsed = newest in front, older peeking out; expanded = a scrollable list.
    _layout(instant = false) {
        if (!this._stack || this._disabling)
            return;
        const cards = this._cardsNewestFirst();
        const collapsedHeight = cards.length
            ? cards[0].get_preferred_height(-1)[1] + Math.min(PEEK_CARDS, cards.length - 1) * PEEK_PX : 0;
        const wantButton = this._expanded && cards.length >= 2;
        if (!cards.length) {
            this._animateCloseAll(false, 0, 0);
            this._scrollY = 0;
            this._velocity = 0;
            this._target = null;
            this._ticker.stop();
            this._cards.set_size(0, 0);
            this._reserve = 0;
            this._hideThumb();
            return;
        }
        // Width comes from CSS (.notification-banner); we only read it, and pin the area to it.
        this._cardWidth = cards[0].get_preferred_width(-1)[1];
        this._heights = cards.map(c => c.get_preferred_height(-1)[1]);
        this._cards.width = this._cardWidth;
        const duration = instant ? 0 : ANIM_MS;
        const mode = Clutter.AnimationMode.EASE_OUT_QUAD;
        const reserve = BOTTOM && wantButton ? this._buttonReserve() : 0;

        if (this._expanded) {
            this._layoutSerial++;
            this._total = this._heights.reduce((a, h) => a + h, 0) + GAP_PX * (cards.length - 1);
            this._visible = Math.min(this._total, this._maxListHeight());
            this._scrollY = Math.max(0, Math.min(this._scrollY, this._total - this._visible));
            this._setCardsHeight(this._visible, reserve);
            this._placeExpanded(duration);
            this._animateCloseAll(wantButton, this._visible - collapsedHeight, duration);
            if (this._closeAllShown)
                this._placeCloseAll();
            return;
        }

        this._animateCloseAll(false, 0, duration);
        const wasScrolled = this._scrollY > 0.5;
        this._scrollY = 0;
        this._velocity = 0;
        this._target = null;
        this._ticker.stop();
        this._hideThumb();
        const peeking = Math.min(PEEK_CARDS, cards.length - 1);
        const H = this._heights[0] + peeking * PEEK_PX;
        // Shrinking with animation: keep the area (and the stack's place) while the cards fold,
        // so nothing gets clipped or jumps; at the bottom the cards fold down to the bottom edge.
        // The area shrinks after the animation, invisibly (cards are compensated).
        const serial = ++this._layoutSerial;
        const defer = duration > 0 && !wasScrolled && H < this._cards.height;
        const offset = defer && BOTTOM ? (this._cards.height + this._reserve) - (H + reserve) : 0;
        if (defer) {
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, duration + 30, () => {
                if (serial === this._layoutSerial && !this._expanded && this._stack)
                    this._setCardsHeight(H, reserve);
                return GLib.SOURCE_REMOVE;
            });
        } else {
            this._setCardsHeight(H, reserve);
        }
        cards.forEach((card, k) => {
            const depth = Math.min(k, PEEK_CARDS);
            const scale = 1 - depth * PEEK_SCALE;
            // far edge of card k sits depth*PEEK_PX beyond the front card's far edge
            const yTop = this._heights[0] + depth * PEEK_PX - this._heights[k];
            const y = yTop + offset;
            const opacity = k > PEEK_CARDS ? 0 : 255 - depth * 70;
            card.reactive = k === 0;
            if (wasScrolled) { // don't slide everything back through the visible area
                card.remove_all_transitions();
                card.set_position(0, y);
                card.set_scale(scale, scale);
                card.opacity = opacity;
            } else {
                card.ease({y, scale_x: scale, scale_y: scale, opacity, duration, mode});
            }
        });
    }

    // ---- timers ----------------------------------------------------------

    _pinAll() {
        for (const item of this._items.values()) {
            item.pinned = true;
            item.waiting = false;
            if (item.timeoutId)
                GLib.source_remove(item.timeoutId);
            item.timeoutId = 0;
        }
    }

    _armTimeout(notification) {
        const item = this._items.get(notification);
        if (!item || item.pinned)
            return;
        if (item.timeoutId)
            GLib.source_remove(item.timeoutId);
        item.timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TIMEOUT_MS, () => {
            item.timeoutId = 0;
            if (item.pinned)
                return GLib.SOURCE_REMOVE;
            if (this._expanded || this._pointerInStack()) {
                this._armTimeout(notification); // keep everything while the pointer is on the stack
            } else if (this._idleMonitor.get_idletime() >= AWAY_MS) {
                item.waiting = true;            // you are away: keep it until you come back
                this._waitForUser();
            } else {
                this._remove(notification, true);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _waitForUser() {
        if (this._activeWatchId)
            return;
        // One-shot watch: fires on the first keyboard/mouse input after being idle.
        this._activeWatchId = this._idleMonitor.add_user_active_watch(() => {
            this._activeWatchId = 0;
            for (const [notification, item] of this._items) {
                if (item.waiting) {
                    item.waiting = false;
                    this._armTimeout(notification); // full timeout after you return
                }
            }
        });
    }

    _remove(notification, animate) {
        const item = this._items?.get(notification);
        if (!item)
            return;
        this._items.delete(notification);
        notification.disconnectObject(this);
        if (item.timeoutId)
            GLib.source_remove(item.timeoutId);
        const {msg} = item;
        if (!animate) {
            msg.destroy();
            this._layout();
            return;
        }
        msg.reactive = false;
        msg.ease({opacity: 0, translation_y: -10, duration: ANIM_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => msg.destroy()});
        this._layout();
    }

    _tag(msg) {
        try {
            const source = msg.notification?.source;
            if (!source)
                return;
            // GNOME knows the app only when the sender says so (desktop-entry hint, or a flatpak/snap
            // sandbox id). Otherwise look the sender's name up among all installed apps ourselves.
            // A browser notification from a site installed as a web app: show that app (Teams, Outlook).
            const host = siteOrigins.get(msg.notification);
            const webApp = host ? this._findWebApp(host) : null;
            const app = webApp ?? source.app ?? this._findApp(source.title);
            const keys = [source.title, app?.get_id?.(), webApp?.get_name?.()].filter(Boolean).join(' ');
            const match = APPS.find(([re]) => re.test(keys));
            msg.add_style_class_name(match ? match[1] : 'notif-app-other');
            // Header icon: the app's own icon; failing that, the notification's icon
            // (GNOME would show a generic placeholder).
            const headerIcon = msg._header?.get_first_child?.();
            const gicon = webApp ? webApp.get_icon()
                : source.app ? null : app?.get_icon?.() ?? msg.notification.gicon;
            if (headerIcon instanceof St.Icon && gicon)
                headerIcon.gicon = gicon;
            console.debug(`notif-stack: shown "${keys}" -> ${msg.get_style_class_name()}`);
        } catch (e) {
            console.warn(`notif-stack: ${e}`);
        }
    }

    // Installed app by a sender name such as "Bambu Studio" or "orca-slicer". Covers every way an
    // app can be installed (deb, snap, flatpak, AppImage, ~/.local): all of them end up as .desktop
    // files that Shell.AppSystem reads. Names are compared without case, spaces and punctuation,
    // against the app's Name, desktop id (minus the snap "name_" or flatpak "org.vendor." prefix)
    // and StartupWMClass.
    _findApp(name) {
        const key = norm(name);
        if (!key)
            return null;
        this._ensureAppIndex();
        const id = this._appIndex.get(key);
        return id ? Shell.AppSystem.get_default().lookup_app(id) : null;
    }

    _ensureAppIndex() {
        const appSys = Shell.AppSystem.get_default();
        if (!this._appIndex) {
            this._appIndex = new Map();
            this._webApps = [];
            for (const info of appSys.get_installed()) {
                const id = info.get_id();
                if (!id || info.get_nodisplay?.())
                    continue;
                if (WEB_APP_ID.test(id))
                    this._webApps.push({name: norm(info.get_name()), id});
                const base = id.replace(/\.desktop$/, '');
                const name = info.get_name();
                const names = [name, name?.replace(/\s*\([^)]*\)\s*$/, ''), // "Outlook (PWA)" -> "Outlook"
                    base, base.split('_').pop(), base.split('.').pop(), info.get_startup_wm_class?.()];
                for (const n of names) {
                    const k = norm(n);
                    if (k && !this._appIndex.has(k))
                        this._appIndex.set(k, id);
                }
            }
            this._appSysId ||= appSys.connect('installed-changed', () => {
                this._appIndex = null;
            });
        }
    }

    // Installed browser web app for a site host, or null.
    _findWebApp(host) {
        this._ensureAppIndex();
        const labels = host.split('.').map(norm)
            .filter(l => l.length >= 4 && !GENERIC_LABELS.has(l));
        for (const label of labels) {
            const hit = this._webApps.find(w => w.name.includes(label));
            if (hit)
                return Shell.AppSystem.get_default().lookup_app(hit.id);
        }
        return null;
    }
}
