// SPDX-License-Identifier: GPL-2.0-or-later
// Checks the in-process GResource reader against the `gresource` CLI it replaced: for each
// file, the menus compiledMenus() parses must equal the menus parsed from `gresource list` +
// `gresource extract`. Needs the CLI (libglib2.0-bin on Ubuntu, glib2-devel on Fedora).
// Run: npm run build && gjs -m tools/gresource-check.js FILE...
//   e.g. find /usr/bin /usr/libexec -type f | xargs gjs -m tools/gresource-check.js
// Prints one line per file that has .ui resources, then a summary; exits 1 on a mismatch.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';
import {compiledMenus} from '../dist/sources/compiled.js';
import {parseMenus} from '../dist/menuxml.js';

function cli(...argv) {
    const proc = Gio.Subprocess.new(['gresource', ...argv], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
    const [, stdout] = proc.communicate_utf8(null, null);
    return proc.get_successful() ? stdout ?? '' : '';
}

function referenceMenus(path) {
    const uis = cli('list', path).split('\n').filter(r => r.endsWith('.ui'));
    return {uis: uis.length, menus: uis.map(r => cli('extract', path, r)).flatMap(xml => (xml.includes('<menu') ? parseMenus(xml) : []))};
}

const loop = new GLib.MainLoop(null, false);
let checked = 0, withUi = 0, failed = 0;
(async () => {
    for (const path of ARGV) {
        if (!GLib.file_test(path, GLib.FileTest.IS_REGULAR))
            continue;
        checked++;
        const ref = referenceMenus(path);
        const ours = await compiledMenus(path);
        if (ref.uis === 0 && ours.length === 0)
            continue;
        withUi++;
        const same = JSON.stringify(ours) === JSON.stringify(ref.menus);
        if (!same)
            failed++;
        print(`${same ? 'PASS' : 'FAIL'} ${path}: ${ref.uis} .ui, ${ref.menus.length} menus from gresource, ${ours.length} in-process`);
    }
    print(`SUMMARY checked=${checked} with-ui=${withUi} mismatched=${failed}`);
    loop.quit();
})().catch(e => {
    print(`ERROR ${e}\n${e.stack}`);
    failed++;
    loop.quit();
});
loop.run();
System.exit(failed ? 1 : 0);
