// com.canonical.dbusmenu client for windows registered with the AppMenu registrar.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import type {MenuHandle, MenuItem, MenuItemId, MenuSource, WindowInfo} from '../model.ts';
import {convertLayout, emptySubmenus, type DbusLayout} from '../dbusmenuconvert.ts';
import {dbusCall} from './dbus.ts';
import type {Registrar} from './registrar.ts';
import {windowMenuPath} from '../xid.ts';

const IFACE = 'com.canonical.dbusmenu';
const PREFETCH_DEPTH = 3; // menu bar > submenu > nested submenu

class DbusMenu implements MenuHandle {
    readonly source = 'dbusmenu' as const;
    readonly #bus = Gio.DBus.session;
    readonly #name: string;
    readonly #path: string;
    readonly #listeners: (() => void)[] = [];
    readonly #signalSub: number;
    #items: readonly MenuItem[] = [];
    // Submenus already sent AboutToShow. A rebuilt menu gets new ids, so each id is asked once.
    readonly #asked = new Set<MenuItemId>();
    #inflight: Promise<void> | null = null;
    #dirty = false;
    #destroyed = false;

    constructor(name: string, path: string) {
        this.#name = name;
        this.#path = path;
        this.#signalSub = this.#bus.signal_subscribe(name, IFACE, null, path, null, Gio.DBusSignalFlags.NONE,
            (_c, _s, _p, _i, signal) => {
                if (signal === 'LayoutUpdated' || signal === 'ItemsPropertiesUpdated')
                    this.#refetch();
            });
    }

    readonly items = () => this.#items;

    readonly activate = (id: MenuItemId) => {
        this.#call('Event', new GLib.Variant('(isvu)', [Number(id), 'clicked', new GLib.Variant('i', 0), 0]), '()')
            .catch(e => console.error(`unfold-global-menu: dbusmenu Event ${id} failed`, e));
    };

    readonly aboutToShow = (id: MenuItemId) => {
        this.#call('AboutToShow', new GLib.Variant('(i)', [Number(id)]), '(b)')
            .then(reply => {
                if ((reply.deepUnpack() as [boolean])[0])
                    this.#refetch();
            })
            .catch(() => {}); // AboutToShow is optional in the protocol
    };

    readonly closed = (id: MenuItemId) => {
        this.#call('Event', new GLib.Variant('(isvu)', [Number(id), 'closed', new GLib.Variant('i', 0), 0]), '()')
            .catch(() => {});
    };

    readonly onChanged = (listener: () => void) => {
        this.#listeners.push(listener);
    };

    readonly destroy = () => {
        this.#destroyed = true;
        this.#bus.signal_unsubscribe(this.#signalSub);
        this.#listeners.length = 0;
    };

    // Refetch the whole layout; resolves once the layout is current. Calls that arrive
    // mid-fetch coalesce into one more GetLayout and share the same promise.
    fetch(): Promise<void> {
        if (this.#inflight) {
            this.#dirty = true;
            return this.#inflight;
        }
        this.#inflight = (async () => {
            try {
                do {
                    this.#dirty = false;
                    const reply = await this.#call('GetLayout', new GLib.Variant('(iias)', [0, -1, []]), '(u(ia{sv}av))');
                    if (this.#destroyed)
                        return;
                    const [, root] = reply.recursiveUnpack() as [number, DbusLayout];
                    this.#items = convertLayout(root[2]);
                    for (const listener of this.#listeners)
                        listener();
                } while (this.#dirty && !this.#destroyed);
            } finally {
                this.#inflight = null;
            }
        })();
        return this.#inflight;
    }

    // Electron and Chromium fill each submenu only after AboutToShow, and GNOME will not
    // open an empty menu, so the click that would send AboutToShow never happens. Ask for
    // every empty submenu up front, level by level, and again whenever the app rebuilds the
    // menu. Electron answers false even when it did fill the menu, so refetch regardless.
    async prefetch(): Promise<void> {
        for (let depth = 0; depth < PREFETCH_DEPTH && !this.#destroyed; depth++) {
            const empty = emptySubmenus(this.#items).filter(id => !this.#asked.has(id));
            if (empty.length === 0)
                return;
            for (const id of empty)
                this.#asked.add(id);
            await Promise.all(empty.map(id =>
                this.#call('AboutToShow', new GLib.Variant('(i)', [Number(id)]), '(b)').catch(() => null)));
            await this.fetch();
        }
    }

    #refetch(): void {
        this.fetch().then(() => this.prefetch()).catch(e => console.error('unfold-global-menu: dbusmenu GetLayout failed', e));
    }

    #call(method: string, args: GLib.Variant, reply: string): Promise<GLib.Variant> {
        return dbusCall(this.#bus, this.#name, this.#path, IFACE, method, args, reply);
    }
}

export function dbusmenuSource(registrar: Registrar): MenuSource {
    return {
        name: 'dbusmenu',
        async resolve(win: WindowInfo) {
            if (win.xid === null)
                return null;
            const registered = await registrar.lookup(win.xid);
            // Without a registration, a window that names its bus but exports no GMenu may
            // serve dbusmenu at its own path (our GTK module, in apps that cannot register).
            const gtk = win.gtk;
            const loc = registered ?? (gtk && !gtk.menubarPath && !gtk.appMenuPath
                ? {sender: gtk.busName, path: windowMenuPath(win.xid)}
                : null);
            if (!loc)
                return null;
            const menu = new DbusMenu(loc.sender, loc.path);
            try {
                await menu.fetch();
                await menu.prefetch();
            } catch (e) {
                if (registered) // an unregistered guess failing is the common case
                    console.error(`unfold-global-menu: dbusmenu GetLayout failed for ${win.appName}`, e);
            }
            if (menu.items().length === 0) {
                menu.destroy();
                return null;
            }
            return menu;
        },
    };
}
