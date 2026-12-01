// SPDX-License-Identifier: GPL-2.0-or-later
// Renders BarState into the top panel: one PanelMenu.Button per top-level menu,
// after the Activities button, sharing Main.panel.menuManager so hovering
// across buttons switches menus like a menu bar.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import type {BarState, MenuHandle, MenuItem, MenuItemId, WindowId} from '../model.ts';
import {APP_ROOT, describeTree, topLevels, type TopLevel} from '../bar.ts';

// Set by tools/nested-inner.sh: verify.py and click-repro.py read the render lines from shell.log.
const DEBUG = GLib.getenv('UNFOLD_GLOBAL_MENU_DEBUG') === '1';

interface PanelBoxes {
    _leftBox: St.BoxLayout;
    statusArea: Record<string, PanelMenu.Button | undefined>;
}

// An action under the app's name in the panel, such as setting up a snap's menu.
export interface LabelItem {
    readonly label: string;
    readonly run: (() => void) | null; // null: shown as information
}

export type LabelItems = (state: Exclude<BarState, {kind: 'empty'}>) => readonly LabelItem[];

// What one panel button shows. `key` decides whether an existing button is reused.
type Entry =
    | {readonly kind: 'label'; readonly key: string; readonly appName: string; readonly items: readonly LabelItem[]}
    | {readonly kind: 'menu'; readonly key: string; readonly top: TopLevel; readonly handle: MenuHandle; readonly win: WindowId};

interface Shown {
    readonly button: PanelMenu.Button;
    readonly cascade: Cascade | null;
    signature: string;
}

function entriesFor(state: BarState, handleSerial: (h: MenuHandle) => number, labelItems: LabelItems): Entry[] {
    if (state.kind === 'empty')
        return [];
    const label: Entry = {kind: 'label', key: 'label', appName: state.win.appName, items: labelItems(state)};
    switch (state.kind) {
    case 'loading':
    case 'none':
        return [label];
    case 'menu': {
        const serial = handleSerial(state.handle);
        const tops = topLevels(state.handle.items(), state.win.appName);
        const menus: Entry[] = tops.map(top => ({kind: 'menu', key: `${serial}:${top.id}`, top, handle: state.handle, win: state.win.id}));
        // A flat menu is already shown under the app's name.
        if (tops.some(top => top.id === APP_ROOT))
            return menus;
        return [label, ...menus];
    }
    }
}

function signatureOf(entry: Entry): string {
    return entry.kind === 'label' ? JSON.stringify([entry.appName, entry.items.map(i => i.label)]) : JSON.stringify(entry.top);
}

export class MenuBar {
    readonly #shown = new Map<string, Shown>();
    readonly #serials = new WeakMap<MenuHandle, number>();
    #nextSerial = 0;
    #nextRole = 0;
    #logged = '';
    #state: BarState = {kind: 'empty'};
    #destroyed = false;
    readonly #labelItems: LabelItems;

    constructor(labelItems: LabelItems) {
        this.#labelItems = labelItems;
    }

    render(state: BarState): void {
        this.#state = state;
        const entries = entriesFor(state, h => this.#serialOf(h), this.#labelItems);
        this.#log(state, entries);
        const keys = new Set(entries.map(e => e.key));
        const labelEntry = entries.find(e => e.kind === 'label');
        for (const [key, shown] of this.#shown) {
            const staleLabel = key === labelEntry?.key && shown.signature !== signatureOf(labelEntry);
            if (!keys.has(key) || staleLabel) {
                shown.button.destroy();
                this.#shown.delete(key);
            }
        }
        const panel = Main.panel as unknown as PanelBoxes;
        const box = panel._leftBox;
        const activities = panel.statusArea.activities?.container;
        const first = activities ? box.get_children().indexOf(activities) + 1 : 0;
        entries.forEach((entry, i) => {
            const shown = this.#shown.get(entry.key);
            const signature = signatureOf(entry);
            if (!shown) {
                const button = this.#create(entry, signature);
                Main.panel.addToStatusArea(`unfold-global-menu-${this.#nextRole++}`, button, first + i, 'left');
                return;
            }
            box.set_child_at_index(shown.button.container, first + i);
            if (shown.signature !== signature && entry.kind === 'menu') {
                shown.signature = signature;
                shown.cascade?.fill(entry.top.children);
            }
        });
    }

    destroy(): void {
        this.#destroyed = true;
        for (const shown of this.#shown.values())
            shown.button.destroy();
        this.#shown.clear();
    }

    #serialOf(handle: MenuHandle): number {
        let serial = this.#serials.get(handle);
        if (serial === undefined) {
            serial = this.#nextSerial++;
            this.#serials.set(handle, serial);
        }
        return serial;
    }

    #create(entry: Entry, signature: string): PanelMenu.Button {
        if (entry.kind === 'label') {
            const button = new PanelMenu.Button(0.0, 'unfold-global-menu', entry.items.length === 0);
            button.add_child(new St.Label({text: entry.appName, style_class: 'unfold-global-menu-app', y_align: Clutter.ActorAlign.CENTER}));
            if (entry.items.length > 0) {
                (button.menu as PopupMenu.PopupMenu).setSourceAlignment(0);
                switchInstantly(button.menu as PopupMenu.PopupMenu);
            }
            for (const item of entry.items) {
                const menuItem = new PopupMenu.PopupMenuItem(item.label);
                menuItem.setSensitive(item.run !== null);
                // The run changes what the items say, so render them again. Not yet: the menu closes
                // after this handler, and rendering now destroys this button under the closing menu.
                menuItem.connect('activate', () => {
                    item.run?.();
                    afterClosed(button.menu as PopupMenu.PopupMenu, () => {
                        if (!this.#destroyed)
                            this.render(this.#state);
                    });
                });
                (button.menu as PopupMenu.PopupMenu).addMenuItem(menuItem);
            }
            this.#track(entry.key, {button, cascade: null, signature});
            return button;
        }
        const {top, handle} = entry;
        const button = new PanelMenu.Button(0.0, top.label, false);
        button.add_child(new St.Label({text: top.label, y_align: Clutter.ActorAlign.CENTER}));
        button.setSensitive(top.enabled);
        const menu = button.menu as PopupMenu.PopupMenu;
        // Hang the menu from the button's left edge, like a menu bar, instead of centering it.
        menu.setSourceAlignment(0);
        switchInstantly(menu);
        // The picked item is sent once the menu has closed and the app has focus back: on X11 the
        // menu's grab takes the focus, and Electron apps ignore a click while unfocused. "closed"
        // follows the click, as the app would see from its own menu bar.
        let picked: MenuItemId | null = null;
        onOpenChanged(menu, open => {
            if (open) {
                handle.aboutToShow(top.id);
                return;
            }
            whenFocused(entry.win, () => {
                if (this.#destroyed)
                    return;
                if (picked !== null)
                    handle.activate(picked);
                picked = null;
                handle.closed(top.id);
            });
        });
        const cascade = new Cascade(menu, handle, id => {
            picked = id;
        });
        cascade.fill(top.children);
        this.#track(entry.key, {button, cascade, signature});
        return button;
    }

    // The shell can destroy a button itself: at shutdown it tears down the panel without
    // calling disable(), and focus then drops to none. Forget the button so render() never
    // touches a disposed actor.
    #track(key: string, shown: Shown): void {
        this.#shown.set(key, shown);
        shown.button.connect('destroy', () => {
            if (this.#shown.get(key) === shown)
                this.#shown.delete(key);
        });
    }

    #log(state: BarState, entries: readonly Entry[]): void {
        if (!DEBUG)
            return;
        const text = state.kind === 'menu'
            ? `${state.win.appName} via ${state.handle.source}\n${describeTree(entries.flatMap(e => (e.kind === 'menu' ? [e.top] : [])))}`
            : state.kind === 'empty' ? 'empty'
                : `${state.kind} ${state.win.appName}${state.kind === 'none' ? ` (xid ${state.win.xid ?? 'none'}, gtk ${state.win.gtk ? 'props' : 'no props'})` : ''}`;
        if (text !== this.#logged)
            console.log(`unfold-global-menu: render ${text}`);
        this.#logged = text;
    }
}

// @girs/gnome-shell 46.0.2 declares an empty signal map for popup menus.
function onOpenChanged(menu: PopupMenu.PopupMenuBase, listener: (open: boolean) => void): void {
    (menu as unknown as {connect: (s: string, cb: (m: unknown, open: boolean) => void) => number})
        .connect('open-state-changed', (_m, open) => listener(open));
}

const FOCUS_WAIT_MS = 300;

// Runs `run` once the window has focus, or after FOCUS_WAIT_MS if focus went elsewhere.
function whenFocused(id: WindowId, run: () => void): void {
    const focused = () => global.display.focus_window?.get_id() === id;
    if (focused()) {
        run();
        return;
    }
    const finish = () => {
        global.display.disconnect(signal);
        GLib.source_remove(timeout);
        run();
    };
    const signal = global.display.connect('notify::focus-window', () => {
        if (focused())
            finish();
    });
    const timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FOCUS_WAIT_MS, () => {
        finish();
        return GLib.SOURCE_REMOVE;
    });
}

// Runs `run` once the menu has closed and its close callback has returned.
function afterClosed(menu: PopupMenu.PopupMenu, run: () => void): void {
    const later = () => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        run();
        return GLib.SOURCE_REMOVE;
    });
    if (!menu.isOpen) {
        later();
        return;
    }
    const m = menu as unknown as {connect: (s: string, cb: () => void) => number; disconnect: (id: number) => void};
    const id = m.connect('menu-closed', () => {
        m.disconnect(id);
        later();
    });
}

// The panel's menu manager fades one menu out and the next in when the pointer moves to another
// button. Our menus hang from adjacent buttons and overlap, so a quick sweep across the bar stacks
// half-faded menus. Switch at once instead, like a menu bar. FADE is the manager's switch animation.
function switchInstantly(menu: PopupMenu.PopupMenu): void {
    type Animate = (animate: BoxPointer.PopupAnimation) => void;
    const m = menu as unknown as {open: Animate; close: Animate};
    const open = m.open.bind(menu);
    const close = m.close.bind(menu);
    const instant = (a: BoxPointer.PopupAnimation) => (a === BoxPointer.PopupAnimation.FADE ? BoxPointer.PopupAnimation.NONE : a);
    m.open = a => open(instant(a));
    m.close = a => close(instant(a));
}

const ORNAMENTS = {
    check: [PopupMenu.Ornament.NONE, PopupMenu.Ornament.CHECK],
    radio: [PopupMenu.Ornament.NO_DOT, PopupMenu.Ornament.DOT],
} as const;

// @girs/gnome-shell types global.stage as a plain actor.
const stage = () => global.stage as Clutter.Stage;

function panelButtonAt(actor: Clutter.Actor): PanelMenu.Button | null {
    for (let a: Clutter.Actor | null = actor; a; a = a.get_parent()) {
        if (a instanceof PanelMenu.Button)
            return a.reactive && Main.panel.contains(a) ? a : null;
    }
    return null;
}

// How long the pointer may cross other items on its way into an open submenu.
const CLOSE_DELAY_MS = 200;
// How many pointer positions back the aim triangle starts.
const TRAIL = 4;

type Point = readonly [number, number];

// Whether the pointer, moving from `from` to `to`, heads for the near edge of `menu`: macOS's aim
// triangle. Moving down a list of submenu items fails it, so their submenus switch at once.
function aimsAt(from: Point, to: Point, menu: Clutter.Actor, source: Clutter.Actor): boolean {
    const [x, y] = menu.get_transformed_position();
    const [w, h] = menu.get_transformed_size();
    const edge = x < source.get_transformed_position()[0] ? x + w : x;
    const corners: Point[] = [from, [edge, y], [edge, y + h]];
    const sides = corners.map((a, i) => {
        const b = corners[(i + 1) % 3];
        return Math.sign((b[0] - a[0]) * (to[1] - a[1]) - (b[1] - a[1]) * (to[0] - a[0]));
    });
    return !sides.includes(1) || !sides.includes(-1);
}

const HIGHLIGHT = ['focus', 'selected'];

type Submenu = Extract<MenuItem, {kind: 'submenu'}>;

// A submenu item and the menu level it sits in: 0 for the panel menu.
interface Source {
    readonly item: PopupMenu.PopupMenuItem;
    readonly node: Submenu;
    readonly depth: number;
}

// One open submenu. Its grab sits on top of its parent's, so only the deepest open menu gets events.
interface Level {
    readonly source: PopupMenu.PopupMenuItem;
    readonly menu: PopupMenu.PopupMenu;
    readonly grab: Clutter.Grab;
    readonly events: number; // the captured-event handler
}

// A panel menu whose submenus open as their own menus beside the parent item, like macOS.
class Cascade {
    readonly #root: PopupMenu.PopupMenu;
    readonly #handle: MenuHandle;
    readonly #pick: (id: MenuItemId) => void;
    readonly #levels: Level[] = [];
    readonly #sources = new Map<MenuItemId, Source>();
    // The ids of the open submenus, outermost first. Refills keep it, so the
    // submenus stay open when the app fills one of them lazily.
    #path: MenuItemId[] = [];
    #closeTimer = 0;
    #trail: Point[] = [];

    constructor(root: PopupMenu.PopupMenu, handle: MenuHandle, pick: (id: MenuItemId) => void) {
        this.#root = root;
        this.#handle = handle;
        this.#pick = pick;
        onOpenChanged(root, open => {
            if (!open)
                this.#closeFrom(0);
        });
    }

    fill(items: readonly MenuItem[]): void {
        this.#drop(0);
        this.#sources.clear();
        this.#root.removeAll();
        this.#fill(this.#root, items, 0);
        for (const id of this.#path) {
            const source = this.#sources.get(id);
            if (!source) {
                this.#path.length = this.#levels.length;
                break;
            }
            if (!this.#open(source, false))
                break;
        }
    }

    #fill(menu: PopupMenu.PopupMenuBase, items: readonly MenuItem[], depth: number): void {
        for (const item of items) {
            if (item.kind === 'separator') {
                menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            } else if (item.kind === 'action') {
                const entry = new PopupMenu.PopupMenuItem(item.label);
                if (item.toggle)
                    entry.setOrnament(ORNAMENTS[item.toggle.type][Number(item.toggle.on)]);
                if (item.accel) {
                    entry.add_child(new St.Label({
                        text: item.accel, style_class: 'unfold-global-menu-accel', opacity: 140, x_expand: true, x_align: Clutter.ActorAlign.END,
                    }));
                }
                entry.setSensitive(item.enabled);
                entry.connect('activate', () => this.#pick(item.id));
                menu.addMenuItem(entry);
            } else {
                const entry = new PopupMenu.PopupMenuItem(item.label);
                const arrow = PopupMenu.arrowIcon(St.Side.RIGHT);
                arrow.x_expand = true;
                arrow.x_align = Clutter.ActorAlign.END;
                entry.add_child(arrow);
                entry.setSensitive(item.enabled);
                const source: Source = {item: entry, node: item, depth};
                this.#sources.set(item.id, source);
                // Opening replaces activating, so the parent menu never sees an activate and stays open.
                entry.activate = event => {
                    if (this.#open(source, true) && event?.type() === Clutter.EventType.KEY_PRESS)
                        this.#levels[depth].menu.actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
                };
                // Motion rather than hover: after Escape the pointer may still rest on the item.
                entry.connect('motion-event', () => {
                    this.#open(source, true);
                    return Clutter.EVENT_PROPAGATE;
                });
                entry.connect('key-press-event', (_a: unknown, event: Clutter.Event) => {
                    if (event.get_key_symbol() !== Clutter.KEY_Right)
                        return Clutter.EVENT_PROPAGATE;
                    entry.activate(event);
                    return Clutter.EVENT_STOP;
                });
                menu.addMenuItem(entry);
            }
        }
    }

    // Returns whether the submenu is open: an app may fill it only after aboutToShow.
    #open(source: Source, user: boolean): boolean {
        const {item, node, depth} = source;
        if (this.#levels[depth]?.source === item)
            return true;
        this.#closeFrom(depth);
        if (!this.#root.isOpen || !item.sensitive)
            return false;
        this.#path = [...this.#path.slice(0, depth), node.id];
        if (user)
            this.#handle.aboutToShow(node.id);
        const menu = new PopupMenu.PopupMenu(item, 0, St.Side.LEFT);
        menu.setSourceAlignment(0);
        (menu as unknown as {_setParent: (m: PopupMenu.PopupMenuBase) => void})
            ._setParent(depth === 0 ? this.#root : this.#levels[depth - 1].menu);
        Main.uiGroup.add_child(menu.actor);
        this.#fill(menu, node.children, depth + 1);
        menu.open(false);
        if (!menu.isOpen) {
            menu.destroy();
            return false;
        }
        const grab = Main.pushModal(menu.actor, {actionMode: Shell.ActionMode.POPUP});
        // Line the first item up with the item the submenu hangs from.
        menu.actor.translation_y = -(menu.box.get_theme_node().get_padding(St.Side.TOP) +
            item.get_theme_node().get_padding(St.Side.TOP));
        // Keep the item highlighted while its submenu holds the focus. GNOME 46 styles :focus, 47 and later :selected.
        for (const pseudo of HIGHLIGHT)
            item.add_style_pseudo_class(pseudo);
        const events = menu.actor.connect('captured-event', (_a: unknown, event: Clutter.Event) => this.#onEvent(depth, event));
        // The menu closes itself too, for example when its item unmaps.
        onOpenChanged(menu, open => {
            if (!open)
                this.#closeFrom(depth);
        });
        this.#levels.push({source: item, menu, grab, events});
        return true;
    }

    #closeFrom(depth: number): void {
        this.#path.length = Math.min(this.#path.length, depth);
        this.#drop(depth);
    }

    // Destroys the open submenus from `depth` in, and keeps the path.
    #drop(depth: number): void {
        this.#cancelClose();
        while (this.#levels.length > depth) {
            const {source, menu, grab, events} = this.#levels.pop()!;
            // Before popModal, which gives the focus back to the item and so restyles it.
            for (const pseudo of HIGHLIGHT)
                source.remove_style_pseudo_class(pseudo);
            // popModal sends the menu a last crossing event, and the menu has left #levels.
            menu.actor.disconnect(events);
            Main.popModal(grab);
            menu.destroy();
        }
    }

    // Only the deepest open submenu gets events, because its grab is on top.
    #onEvent(depth: number, event: Clutter.Event): boolean {
        const level = this.#levels[depth];
        const type = event.type();
        if (type === Clutter.EventType.KEY_PRESS) {
            const key = event.get_key_symbol();
            const opensLeft = level.menu.actor.x < level.source.get_transformed_position()[0];
            if (key === Clutter.KEY_Escape || key === (opensLeft ? Clutter.KEY_Right : Clutter.KEY_Left)) {
                this.#closeFrom(depth);
                level.source.grab_key_focus();
                return Clutter.EVENT_STOP;
            }
            if ((key === Clutter.KEY_Down || key === Clutter.KEY_Up) && stage().get_key_focus() === level.menu.actor) {
                level.menu.actor.navigate_focus(null,
                    key === Clutter.KEY_Down ? St.DirectionType.TAB_FORWARD : St.DirectionType.TAB_BACKWARD, false);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }
        const target = stage().get_event_actor(event);
        if (!target || level.menu.actor.contains(target)) {
            this.#cancelClose();
            return Clutter.EVENT_PROPAGATE;
        }
        const press = type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN;
        const enter = type === Clutter.EventType.ENTER &&
            (event.get_flags() & Clutter.EventFlags.FLAG_GRAB_NOTIFY) === 0;
        const move = enter || type === Clutter.EventType.MOTION;
        if (!press && !move)
            return Clutter.EVENT_PROPAGATE;
        const to: Point = event.get_coords();
        const from = this.#trail[0] ?? to;
        this.#trail = [...this.#trail.slice(1 - TRAIL), to];
        // The deepest menu under the pointer, among this submenu's ancestors.
        const menus = [this.#root, ...this.#levels.slice(0, depth).map(l => l.menu)];
        let under = menus.length - 1;
        while (under >= 0 && !menus[under].actor.contains(target))
            under--;
        if (under < 0) {
            if (press) {
                this.#root.close(true);
                return Clutter.EVENT_STOP;
            }
            if (!enter)
                return Clutter.EVENT_PROPAGATE;
            // Our grab hides the pointer from the panel's menu manager, so switch to a hovered panel menu here.
            // Opening it makes the manager close this menu, and its submenus with it.
            const button = panelButtonAt(target);
            if (button && button.menu !== this.#root)
                button.menu.open(false);
            return Clutter.EVENT_PROPAGATE;
        }
        // Over the item a submenu hangs from, that submenu stays.
        const keep = this.#levels[under].source.contains(target) ? under + 1 : under;
        if (keep > depth) {
            this.#cancelClose();
        } else if (press) {
            this.#closeToPointer(keep);
            return Clutter.EVENT_STOP;
        } else if (!aimsAt(from, to, this.#levels[under].menu.actor, this.#levels[under].source)) {
            this.#closeToPointer(keep);
        } else if (!this.#closeTimer) {
            this.#scheduleClose(keep);
        }
        return Clutter.EVENT_PROPAGATE;
    }

    #scheduleClose(depth: number): void {
        this.#cancelClose();
        this.#closeTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CLOSE_DELAY_MS, () => {
            this.#closeTimer = 0;
            this.#closeToPointer(depth);
            return GLib.SOURCE_REMOVE;
        });
    }

    // popModal gives the focus back to the submenu's item, but the item under the pointer should have it,
    // and open its own submenu if it has one.
    #closeToPointer(depth: number): void {
        this.#closeFrom(depth);
        const menu = depth === 0 ? this.#root : this.#levels[depth - 1].menu;
        const hovered = menu.box.get_children().find(child => child instanceof St.Widget && child.hover);
        if (!hovered)
            return;
        const source = [...this.#sources.values()].find(s => s.item === hovered);
        if (!source || !this.#open(source, true))
            hovered.grab_key_focus();
    }

    #cancelClose(): void {
        if (this.#closeTimer)
            GLib.source_remove(this.#closeTimer);
        this.#closeTimer = 0;
    }
}
