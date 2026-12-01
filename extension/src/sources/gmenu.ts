// SPDX-License-Identifier: GPL-2.0-or-later
// GMenuModel menus: exported by GTK apps over D-Bus (org.gtk.Menus), or built
// locally from compiled .ui files (sources/compiled.ts). Both go through liveMenu.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import type {MenuHandle, MenuItem, MenuItemId, MenuSource, SourceName, Toggle, WindowInfo} from '../model.ts';
import {convertMenu, menubarTopLevel, type ActionsView, type Binding, type MenuModelView, type MissingAction} from '../gmenuconvert.ts';
import {dbusCall} from './dbus.ts';

type Gtk = NonNullable<WindowInfo['gtk']>;

// The window's exported action groups, keyed by the prefix menus use ("app.quit", "win.close").
export type ActionGroups = ReadonlyMap<string, Gio.DBusActionGroup>;

// appmenu-gtk-module (and unity-gtk-module before it) exports a plain GtkMenuBar, as in
// SWT and other non-GApplication apps, with its actions as group "unity" on the menubar path.
const MENUBAR_EXPORTER_PATH = /^\/(org\/appmenu|com\/canonical\/unity)\/gtk\//;

function exporterPath(gtk: Gtk): string | null {
    return gtk.menubarPath && MENUBAR_EXPORTER_PATH.test(gtk.menubarPath) ? gtk.menubarPath : null;
}

export function actionGroups(gtk: Gtk): ActionGroups {
    const groups = new Map<string, Gio.DBusActionGroup>();
    for (const [prefix, path] of [['app', gtk.applicationPath], ['win', gtk.windowPath], ['unity', exporterPath(gtk)]] as const) {
        if (!path)
            continue;
        const group = Gio.DBusActionGroup.get(Gio.DBus.session, gtk.busName, path);
        group.list_actions(); // starts the async DescribeAll; 'action-added' follows
        groups.set(prefix, group);
    }
    return groups;
}

function split(groups: ActionGroups, action: string): [Gio.DBusActionGroup, string] | null {
    const dot = action.indexOf('.');
    const group = groups.get(action.slice(0, dot));
    return group && dot > 0 ? [group, action.slice(dot + 1)] : null;
}

function actionsView(groups: ActionGroups): ActionsView<GLib.Variant> {
    return {
        exists: action => {
            const found = split(groups, action);
            return found !== null && found[0].has_action(found[1]);
        },
        enabled: action => {
            const found = split(groups, action);
            return found !== null && found[0].get_action_enabled(found[1]);
        },
        toggle: (action, target): Toggle | null => {
            const found = split(groups, action);
            const state = found && found[0].get_action_state(found[1]);
            if (!state)
                return null;
            if (target)
                return {type: 'radio', on: state.equal(target)};
            return state.is_of_type(new GLib.VariantType('b')) ? {type: 'check', on: state.get_boolean()} : null;
        },
    };
}

const STRING = new GLib.VariantType('s');

function modelView(model: Gio.MenuModel, visit: (model: Gio.MenuModel) => void): MenuModelView<GLib.Variant> {
    visit(model);
    return {
        count: model.get_n_items(),
        string: (i, attr) => model.get_item_attribute_value(i, attr, STRING)?.get_string()[0] ?? null,
        target: i => model.get_item_attribute_value(i, 'target', null),
        link: (i, link) => {
            const linked = model.get_item_link(i, link);
            return linked ? modelView(linked, visit) : null;
        },
    };
}

// A root menu; a labelled root becomes one submenu with that label.
export interface Root {
    readonly label: string | null;
    readonly model: Gio.MenuModel;
}

const SETTLE_POLL_MS = 50;
const SETTLE_QUIET_MS = 120; // menus and actions load in a burst of replies
const SETTLE_EMPTY_MS = 300; // nothing at all arrived: the export is empty
const SETTLE_MAX_MS = 1500;

export interface LiveMenu extends MenuHandle {
    // Resolves once the lazily loaded models and action groups stop changing.
    readonly settled: () => Promise<void>;
}

export function liveMenu(source: SourceName, roots: readonly Root[], groups: ActionGroups,
    missing: MissingAction): LiveMenu {
    const models = new Map<Gio.MenuModel, number>();
    const groupSignals = [...groups.values()].flatMap(group =>
        ['action-added', 'action-removed', 'action-enabled-changed', 'action-state-changed']
            .map(signal => [group, group.connect(signal, changed)] as const));
    const listeners: (() => void)[] = [];
    let items: MenuItem[] = [];
    let bindings = new Map<MenuItemId, Binding<GLib.Variant>>();
    let lastChange = GLib.get_monotonic_time();
    let idleId = 0;
    let settleId = 0;
    let destroyed = false;

    function visit(model: Gio.MenuModel): void {
        if (!models.has(model))
            models.set(model, model.connect('items-changed', changed));
    }

    function convert(): void {
        const actions = actionsView(groups);
        const next: MenuItem[] = [];
        bindings = new Map();
        roots.forEach((root, k) => {
            const converted = convertMenu(modelView(root.model, visit), actions, missing, `${k}:`);
            converted.bindings.forEach((binding, id) => bindings.set(id, binding));
            if (root.label === null)
                next.push(...menubarTopLevel(converted.items));
            else if (converted.items.length > 0)
                next.push({kind: 'submenu', id: `${k}:root` as MenuItemId, label: root.label, enabled: true, children: converted.items});
        });
        items = next;
    }

    function changed(): void {
        lastChange = GLib.get_monotonic_time();
        if (idleId || destroyed)
            return;
        idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            idleId = 0;
            convert();
            for (const listener of listeners)
                listener();
            return GLib.SOURCE_REMOVE;
        });
    }

    convert();

    return {
        source,
        items: () => items,
        activate: id => {
            const binding = bindings.get(id);
            const found = binding && split(groups, binding.action);
            found?.[0].activate_action(found[1], binding!.target);
        },
        aboutToShow: () => {},
        closed: () => {},
        onChanged: listener => {
            listeners.push(listener);
        },
        settled: () => new Promise(resolve => {
            const start = GLib.get_monotonic_time();
            // Nothing arrived yet: time the silence from here, as the caller may have waited for
            // the app to answer, and its replies are only now on their way.
            if (items.length === 0)
                lastChange = start;
            settleId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SETTLE_POLL_MS, () => {
                const now = GLib.get_monotonic_time();
                const quietMs = (now - lastChange) / 1000;
                const done = destroyed || (now - start) / 1000 >= SETTLE_MAX_MS ||
                    quietMs >= (items.length > 0 ? SETTLE_QUIET_MS : SETTLE_EMPTY_MS);
                if (!done)
                    return GLib.SOURCE_CONTINUE;
                settleId = 0;
                if (!destroyed)
                    convert();
                resolve();
                return GLib.SOURCE_REMOVE;
            });
        }),
        destroy: () => {
            destroyed = true;
            for (const [model, id] of models)
                model.disconnect(id);
            models.clear();
            for (const [group, id] of groupSignals)
                group.disconnect(id);
            if (idleId)
                GLib.source_remove(idleId);
            if (settleId)
                GLib.source_remove(settleId);
            idleId = settleId = 0;
            listeners.length = 0;
        },
    };
}

// Whether the app answers that the export's top-level menu (group 0, menu 0) is empty; the
// subscription is dropped again. The app answers from its main loop, which can stay busy after a
// window took focus: Transmission's first-run dialog takes it before the main window shows. Asking
// tells a busy app from an empty export, where the settle alone cannot.
async function answersEmpty(bus: Gio.DBusConnection, name: string, path: string): Promise<boolean> {
    const group = new GLib.Variant('(au)', [[0]]);
    let reply: GLib.Variant;
    try {
        reply = await dbusCall(bus, name, path, 'org.gtk.Menus', 'Start', group, '(a(uuaa{sv}))');
    } catch (e) {
        // No answer in time leaves it to the settle; any other error (no export at this path,
        // the app gone) is an answer.
        return !(e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.TIMED_OUT));
    }
    dbusCall(bus, name, path, 'org.gtk.Menus', 'End', group, '()').catch(() => {});
    const menus = reply.recursiveUnpack() as [[number, number, unknown[]][]];
    return !menus[0].some(([g, m, items]) => g === 0 && m === 0 && items.length > 0);
}

export const gmenuSource: MenuSource = {
    name: 'gmenu',
    async resolve(win) {
        const gtk = win.gtk;
        if (!gtk || (!gtk.menubarPath && !gtk.appMenuPath))
            return null;
        const bus = Gio.DBus.session;
        const paths = [gtk.appMenuPath, gtk.menubarPath].filter((p): p is string => !!p);
        const empty = exporterPath(gtk) ? null : Promise.all(paths.map(p => answersEmpty(bus, gtk.busName, p)));
        const roots: Root[] = [];
        if (gtk.appMenuPath)
            roots.push({label: win.appName, model: Gio.DBusMenuModel.get(bus, gtk.busName, gtk.appMenuPath)});
        if (gtk.menubarPath)
            roots.push({label: null, model: Gio.DBusMenuModel.get(bus, gtk.busName, gtk.menubarPath)});
        const menu = liveMenu('gmenu', roots, actionGroups(gtk), 'disable');
        // An empty export is returned as is, and at once when the app says so: it may fill later
        // (LibreOffice fills its menu bar after the window maps; DBeaver's exporter stalls while
        // starting up), and the next source still gets its turn (GtkApplication exports an empty
        // menu bar for apps whose menus are in their actions).
        if (!(await empty)?.every(Boolean))
            await menu.settled();
        return menu;
    },
};
