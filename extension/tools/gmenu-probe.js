// SPDX-License-Identifier: GPL-2.0-or-later
// Resolve a live window's GMenu export through gmenuSource, outside GNOME Shell.
// Run: gjs -m tools/gmenu-probe.js <bus name> <menubar path> [Menu/Item to click]   (values from xprop _GTK_*)
import GLib from 'gi://GLib';
import {gmenuSource} from '../dist/sources/gmenu.js';

const [busName, menubarPath, click] = ARGV;
const loop = new GLib.MainLoop(null, false);
const dump = (items, depth = 0) => items.forEach(item => {
    print(`${'  '.repeat(depth)}${item.kind === 'separator' ? '---' : item.label}${item.enabled === false ? ' (insensitive)' : ''}`);
    if (item.kind === 'submenu' && depth < 1)
        dump(item.children, depth + 1);
});
gmenuSource.resolve({id: 0, pid: 0, xid: null, wmClass: null, snap: null, appName: 'probe',
    gtk: {busName, menubarPath, appMenuPath: null, applicationPath: null, windowPath: null}})
    .then(handle => {
        print(handle ? `resolved ${handle.items().length} top-level items` : 'resolved null');
        handle?.onChanged(() => print(`changed: ${handle.items().length} top-level items`));
        dump(handle?.items() ?? []);
        if (handle && click) {
            const target = click.split('/').reduce((items, label) => {
                const found = items?.find(i => i.label === label);
                return found?.kind === 'submenu' ? found.children : found;
            }, handle.items());
            print(target?.id ? `clicking ${click} (enabled: ${target.enabled})` : `no item ${click}`);
            if (target?.id)
                handle.activate(target.id);
        }
    })
    .catch(e => print(`error ${e}`))
    .finally(() => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => loop.quit()));
loop.run();
