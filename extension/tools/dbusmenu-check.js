// SPDX-License-Identifier: GPL-2.0-or-later
// End-to-end check of the registrar + dbusmenu route outside GNOME Shell, because the
// nested Mutter 46 shell segfaults when an Xwayland window takes focus.
// Run: dbus-run-session -- gjs -m tools/dbusmenu-check.js   (npm run check:dbusmenu)
// Starts tools/fake-dbusmenu-app.py (libdbusmenu-glib on X11), lets it register with our
// Registrar, resolves its menu through dbusmenuSource, and clicks Go > History > Today.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {Registrar} from '../dist/sources/registrar.js';
import {dbusmenuSource} from '../dist/sources/dbusmenu.js';

const here = GLib.path_get_dirname(import.meta.url.replace('file://', ''));
const loop = new GLib.MainLoop(null, false);
let status = 1;

function finish(code, msg) {
    print(`${code === 0 ? 'PASS' : 'FAIL'} dbusmenu: ${msg}`);
    status = code;
    loop.quit();
}

function dump(items, depth = 0) {
    for (const item of items) {
        const pad = '  '.repeat(depth);
        if (item.kind === 'separator')
            print(`${pad}---`);
        else
            print(`${pad}${item.toggle?.on ? '[x] ' : ''}${item.label}${item.enabled ? '' : ' (insensitive)'}`);
        if (item.kind === 'submenu')
            dump(item.children, depth + 1);
    }
}

const find = (items, label) => items.find(i => i.label === label);

const registrar = new Registrar();
registrar.start();
const source = dbusmenuSource(registrar);
// Resolve the way the controller does: when the registrar reports a registration.
registrar.onChanged(xid => {
    if (!handle)
        onRegistered(xid).catch(e => finish(1, String(e)));
});

const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE});
launcher.setenv('GDK_BACKEND', 'x11', true);
const app = launcher.spawnv(['/usr/bin/python3', `${here}/fake-dbusmenu-app.py`]);
const out = new Gio.DataInputStream({base_stream: app.get_stdout_pipe()});
let handle = null;

async function onRegistered(xid) {
    handle = {destroy() {}}; // claim the slot so a second registration doesn't race
    handle = await source.resolve({id: 0, pid: 0, xid, wmClass: null, snap: null, appName: 'fake', gtk: null});
    if (!handle)
        return finish(1, `no menu resolved for xid ${xid}`);
    dump(handle.items());
    // Go and Go > History are filled lazily, like Electron menus: they must already have
    // items here, because GNOME will not open an empty menu to trigger AboutToShow.
    const history = find(find(handle.items(), 'Go')?.children ?? [], 'History');
    const today = find(history?.children ?? [], 'Today');
    if (!today)
        return finish(1, 'Go > History > Today missing: lazily filled submenus were not prefetched');
    handle.activate(today.id);
}

function readLine() {
    out.read_line_async(GLib.PRIORITY_DEFAULT, null, (stream, res) => {
        const [line] = stream.read_line_finish_utf8(res);
        if (line === null)
            return finish(1, 'test app exited');
        if (line === 'clicked _Today')
            return finish(0, 'menu resolved through the registrar and Event(clicked) reached the app');
        readLine();
    });
}

readLine();
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 15, () => finish(1, 'timed out'));
loop.run();
handle?.destroy();
registrar.stop();
app.force_exit();
imports.system.exit(status);
