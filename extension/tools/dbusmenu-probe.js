// SPDX-License-Identifier: GPL-2.0-or-later
// Resolve a live X11 window's menu through dbusmenuSource with no registrar entry,
// the way the shell reaches a strict snap, outside GNOME Shell.
// Run: npm run build && gjs -m tools/dbusmenu-probe.js <xid> [Menu/Item to click]
// The window must carry _GTK_UNIQUE_BUS_NAME (set by gtk-module/) and no GTK menubar export.
import GLib from 'gi://GLib';
import {dbusmenuSource} from '../dist/sources/dbusmenu.js';

const [xidArg, click] = ARGV;
const xid = Number(xidArg);
const [, out] = GLib.spawn_command_line_sync(`xprop -id ${xid} _GTK_UNIQUE_BUS_NAME`);
const busName = new TextDecoder().decode(out).match(/"(.*)"/)?.[1];
if (!busName) {
    print('FAIL window has no _GTK_UNIQUE_BUS_NAME');
    imports.system.exit(1);
}

const loop = new GLib.MainLoop(null, false);
const dump = (items, depth = 0) => items.forEach(item => {
    const flags = [item.enabled === false && 'insensitive', item.accel, item.toggle && `${item.toggle.type}:${item.toggle.on}`];
    print(`${'  '.repeat(depth)}${item.kind === 'separator' ? '---' : item.label}${flags.some(Boolean) ? ` (${flags.filter(Boolean).join(', ')})` : ''}`);
    if (item.kind === 'submenu' && depth < 1)
        dump(item.children, depth + 1);
});
const find = (items, path) => path.split('/').reduce((list, label) => {
    const found = list?.find(i => i.label === label);
    return found?.kind === 'submenu' && path.endsWith(label) ? found : found?.kind === 'submenu' ? found.children : found;
}, items);

const registrar = {lookup: async () => null};
dbusmenuSource(registrar).resolve({id: 0, pid: 0, xid, wmClass: null, snap: null, appName: 'probe',
    gtk: {busName, menubarPath: null, appMenuPath: null, applicationPath: null, windowPath: null}})
    .then(handle => {
        print(handle ? `resolved ${handle.items().length} top-level items` : 'resolved null');
        dump(handle?.items() ?? []);
        handle?.onChanged(() => print(`changed: ${handle.items().length} top-level items`));
        const target = handle && click ? find(handle.items(), click) : null;
        if (target) {
            print(`clicking ${click} (enabled: ${target.enabled})`);
            handle.activate(target.id);
        } else if (click) {
            print(`no item ${click}`);
        }
    })
    .catch(e => print(`error ${e}`))
    .finally(() => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => loop.quit()));
loop.run();
