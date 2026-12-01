// SPDX-License-Identifier: GPL-2.0-or-later
// com.canonical.AppMenu.Registrar: where X11 apps (Chrome, Electron, Qt) announce
// the dbusmenu object for each window. We own the name, or ask whoever does.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {dbusCall} from './dbus.ts';

const NAME = 'com.canonical.AppMenu.Registrar';
const PATH = '/com/canonical/AppMenu/Registrar';
const IFACE_XML = `<node><interface name="${NAME}">
  <method name="RegisterWindow"><arg type="u" name="windowId" direction="in"/><arg type="o" name="menuObjectPath" direction="in"/></method>
  <method name="UnregisterWindow"><arg type="u" name="windowId" direction="in"/></method>
  <method name="GetMenuForWindow"><arg type="u" name="windowId" direction="in"/>
    <arg type="s" name="service" direction="out"/><arg type="o" name="menuObjectPath" direction="out"/></method>
  <signal name="WindowRegistered"><arg type="u" name="windowId"/><arg type="s" name="service"/><arg type="o" name="menuObjectPath"/></signal>
  <signal name="WindowUnregistered"><arg type="u" name="windowId"/></signal>
</interface></node>`;

export interface MenuLocation {
    readonly sender: string;
    readonly path: string;
}

// 'pending' until the bus answers our name request; 'remote' when another process owns it.
type Mode = 'pending' | 'local' | 'remote';

export class Registrar {
    readonly #bus = Gio.DBus.session;
    readonly #windows = new Map<number, MenuLocation>();
    readonly #listeners = new Set<(xid: number) => void>();
    #mode: Mode = 'pending';
    #exported: Gio.DBusExportedObject | null = null;
    #ownerId = 0;
    #nameOwnerSub = 0;
    #remoteSub = 0;

    start(): void {
        this.#exported = Gio.DBusExportedObject.wrapJSObject(IFACE_XML, {
            RegisterWindowAsync: ([xid, path]: [number, string], invocation: Gio.DBusMethodInvocation) => {
                const sender = invocation.get_sender();
                if (sender)
                    this.#register(xid, {sender, path});
                invocation.return_value(null);
            },
            UnregisterWindowAsync: ([xid]: [number], invocation: Gio.DBusMethodInvocation) => {
                this.#unregister(xid);
                invocation.return_value(null);
            },
            GetMenuForWindow: (xid: number) => {
                const loc = this.#windows.get(xid);
                return [loc?.sender ?? '', loc?.path ?? '/'];
            },
        });
        this.#exported.export(this.#bus, PATH);

        this.#nameOwnerSub = this.#bus.signal_subscribe('org.freedesktop.DBus', 'org.freedesktop.DBus',
            'NameOwnerChanged', '/org/freedesktop/DBus', null, Gio.DBusSignalFlags.NONE,
            (_c, _s, _p, _i, _sig, params) => {
                const [name, , newOwner] = params.deepUnpack() as [string, string, string];
                if (newOwner === '')
                    this.#dropSender(name);
            });

        this.#ownerId = Gio.bus_own_name_on_connection(this.#bus, NAME, Gio.BusNameOwnerFlags.DO_NOT_QUEUE,
            () => this.#setMode('local'),
            () => this.#setMode('remote'));
    }

    stop(): void {
        if (this.#ownerId)
            Gio.bus_unown_name(this.#ownerId);
        this.#ownerId = 0;
        this.#exported?.unexport();
        this.#exported = null;
        for (const sub of [this.#nameOwnerSub, this.#remoteSub].filter(Boolean))
            this.#bus.signal_unsubscribe(sub);
        this.#nameOwnerSub = this.#remoteSub = 0;
        this.#windows.clear();
        this.#listeners.clear();
    }

    // Called with the xid whenever a window's menu registration changes.
    onChanged(listener: (xid: number) => void): void {
        this.#listeners.add(listener);
    }

    async lookup(xid: number): Promise<MenuLocation | null> {
        if (this.#mode !== 'remote')
            return this.#windows.get(xid) ?? null;
        try {
            const reply = await dbusCall(this.#bus, NAME, PATH, NAME, 'GetMenuForWindow',
                new GLib.Variant('(u)', [xid]), '(so)');
            const [sender, path] = reply.deepUnpack() as [string, string];
            return sender ? {sender, path} : null;
        } catch {
            return null;
        }
    }

    #setMode(mode: Mode): void {
        if (mode === this.#mode)
            return;
        this.#mode = mode;
        console.log(`unfold-global-menu: registrar ${mode === 'local' ? 'owned by us' : 'owned by another process'}`);
        if (mode === 'remote' && !this.#remoteSub) {
            this.#windows.clear();
            this.#remoteSub = this.#bus.signal_subscribe(NAME, NAME, null, PATH, null, Gio.DBusSignalFlags.NONE,
                (_c, _s, _p, _i, _sig, params) => this.#emit((params.deepUnpack() as [number])[0]));
        }
    }

    #register(xid: number, loc: MenuLocation): void {
        this.#windows.set(xid, loc);
        this.#exported?.emit_signal('WindowRegistered', new GLib.Variant('(uso)', [xid, loc.sender, loc.path]));
        this.#emit(xid);
    }

    #unregister(xid: number): void {
        if (!this.#windows.delete(xid))
            return;
        this.#exported?.emit_signal('WindowUnregistered', new GLib.Variant('(u)', [xid]));
        this.#emit(xid);
    }

    #dropSender(sender: string): void {
        for (const [xid, loc] of this.#windows) {
            if (loc.sender === sender)
                this.#unregister(xid);
        }
    }

    #emit(xid: number): void {
        for (const listener of this.#listeners)
            listener(xid);
    }
}
