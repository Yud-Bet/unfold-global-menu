// SPDX-License-Identifier: GPL-2.0-or-later
// Promise wrapper for one D-Bus method call.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const CALL_TIMEOUT_MS = 2000;

export function dbusCall(
    bus: Gio.DBusConnection,
    name: string,
    path: string,
    iface: string,
    method: string,
    args: GLib.Variant | null,
    reply: string,
): Promise<GLib.Variant> {
    return new Promise((resolve, reject) => {
        bus.call(name, path, iface, method, args, new GLib.VariantType(reply), Gio.DBusCallFlags.NO_AUTO_START,
            CALL_TIMEOUT_MS, null, (_bus, res) => {
                try {
                    resolve(bus.call_finish(res));
                } catch (e) {
                    reject(e);
                }
            });
    });
}
