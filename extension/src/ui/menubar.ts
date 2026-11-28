// Renders BarState into the top panel: one PanelMenu.Button per top-level menu,
// after the Activities button, sharing Main.panel.menuManager so hovering
// across buttons switches menus like a menu bar.

import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import type {BarState, MenuHandle, MenuItem} from '../model.ts';
import {APP_ROOT, describeTree, topLevels, type TopLevel} from '../bar.ts';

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
    | {readonly kind: 'menu'; readonly key: string; readonly top: TopLevel; readonly handle: MenuHandle};

interface Shown {
    readonly button: PanelMenu.Button;
    readonly openSubmenus: Set<string>;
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
        const menus: Entry[] = tops.map(top => ({kind: 'menu', key: `${serial}:${top.id}`, top, handle: state.handle}));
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
                Main.panel.addToStatusArea(`global-menu-${this.#nextRole++}`, button, first + i, 'left');
                return;
            }
            box.set_child_at_index(shown.button.container, first + i);
            if (shown.signature !== signature && entry.kind === 'menu') {
                shown.signature = signature;
                const menu = shown.button.menu as PopupMenu.PopupMenu;
                menu.removeAll();
                fill(menu, entry.top.children, entry.handle, shown.openSubmenus);
            }
        });
    }

    destroy(): void {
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
            const button = new PanelMenu.Button(0.0, 'global-menu', entry.items.length === 0);
            button.add_child(new St.Label({text: entry.appName, style_class: 'global-menu-app', y_align: Clutter.ActorAlign.CENTER}));
            if (entry.items.length > 0)
                (button.menu as PopupMenu.PopupMenu).setSourceAlignment(0);
            for (const item of entry.items) {
                const menuItem = new PopupMenu.PopupMenuItem(item.label);
                menuItem.setSensitive(item.run !== null);
                // The run changes what the items say, so render them again.
                menuItem.connect('activate', () => {
                    item.run?.();
                    this.render(this.#state);
                });
                (button.menu as PopupMenu.PopupMenu).addMenuItem(menuItem);
            }
            this.#shown.set(entry.key, {button, openSubmenus: new Set(), signature});
            return button;
        }
        const {top, handle} = entry;
        const button = new PanelMenu.Button(0.0, top.label, false);
        button.add_child(new St.Label({text: top.label, y_align: Clutter.ActorAlign.CENTER}));
        button.setSensitive(top.enabled);
        const menu = button.menu as PopupMenu.PopupMenu;
        // Hang the menu from the button's left edge, like a menu bar, instead of centering it.
        menu.setSourceAlignment(0);
        onOpenChanged(menu, open => (open ? handle.aboutToShow(top.id) : handle.closed(top.id)));
        const openSubmenus = new Set<string>();
        fill(menu, top.children, handle, openSubmenus);
        this.#shown.set(entry.key, {button, openSubmenus, signature});
        return button;
    }

    #log(state: BarState, entries: readonly Entry[]): void {
        const text = state.kind === 'menu'
            ? `${state.win.appName} via ${state.handle.source}\n${describeTree(entries.flatMap(e => (e.kind === 'menu' ? [e.top] : [])))}`
            : state.kind === 'empty' ? 'empty'
                : `${state.kind} ${state.win.appName}${state.kind === 'none' ? ` (xid ${state.win.xid ?? 'none'}, gtk ${state.win.gtk ? 'props' : 'no props'})` : ''}`;
        if (text !== this.#logged)
            console.log(`global-menu: render ${text}`);
        this.#logged = text;
    }
}

// @girs/gnome-shell 46.0.2 declares an empty signal map for popup menus.
function onOpenChanged(menu: PopupMenu.PopupMenuBase, listener: (open: boolean) => void): void {
    (menu as unknown as {connect: (s: string, cb: (m: unknown, open: boolean) => void) => number})
        .connect('open-state-changed', (_m, open) => listener(open));
}

const ORNAMENTS = {
    check: [PopupMenu.Ornament.NONE, PopupMenu.Ornament.CHECK],
    radio: [PopupMenu.Ornament.NO_DOT, PopupMenu.Ornament.DOT],
} as const;

// `openSubmenus` survives refills, so a submenu that the app fills lazily stays open.
function fill(menu: PopupMenu.PopupMenuBase, items: readonly MenuItem[], handle: MenuHandle, openSubmenus: Set<string>): void {
    for (const item of items) {
        if (item.kind === 'separator') {
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        } else if (item.kind === 'action') {
            const entry = new PopupMenu.PopupMenuItem(item.label);
            if (item.toggle)
                entry.setOrnament(ORNAMENTS[item.toggle.type][Number(item.toggle.on)]);
            if (item.accel) {
                entry.add_child(new St.Label({
                    text: item.accel, style_class: 'global-menu-accel', x_expand: true, x_align: Clutter.ActorAlign.END,
                }));
            }
            entry.setSensitive(item.enabled);
            entry.connect('activate', () => handle.activate(item.id));
            menu.addMenuItem(entry);
        } else {
            const sub = new PopupMenu.PopupSubMenuMenuItem(item.label, false);
            sub.setSensitive(item.enabled);
            fill(sub.menu, item.children, handle, openSubmenus);
            menu.addMenuItem(sub);
            const reopen = openSubmenus.has(item.id);
            if (reopen)
                sub.menu.open(false);
            onOpenChanged(sub.menu, open => {
                if (!open) {
                    openSubmenus.delete(item.id);
                    return;
                }
                openSubmenus.add(item.id);
                handle.aboutToShow(item.id);
            });
        }
    }
}
