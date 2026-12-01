// SPDX-License-Identifier: GPL-2.0-or-later
// Exercise the snap module setup against a throwaway HOME and XDG_DATA_HOME.
// Run: HOME=$(mktemp -d) XDG_DATA_HOME=$HOME/data gjs -m tools/snapsetup-check.js <snap>
// Needs the unfold-global-menu-gtk-module package installed and a snap with desktop entries.
import GLib from 'gi://GLib';
import {disableSnapModule, enableSnapModule, refreshSnapModules, snapModuleState} from '../dist/snapsetup.js';

const [snap] = ARGV;
const home = GLib.get_home_dir();
const ls = () => {
    const [, out] = GLib.spawn_command_line_sync(`find ${home} -type f`);
    print(new TextDecoder().decode(out).trim().split('\n').map(l => `  ${l.replace(home, '~')}`).join('\n'));
};
async function main() {
    print(`state: ${snapModuleState(snap)}`);
    if (snapModuleState(snap) === 'missing')
        return 1;
    await enableSnapModule(snap);
    print(`after enable: ${snapModuleState(snap)}`);
    ls();
    const [, entry] = GLib.spawn_command_line_sync(`sh -c "grep -h '^Exec=\\|^X-Global' ${GLib.get_user_data_dir()}/applications/*.desktop"`);
    print(new TextDecoder().decode(entry).trim());
    await refreshSnapModules();
    await disableSnapModule(snap);
    print(`after disable: ${snapModuleState(snap)}`);
    ls();
    return 0;
}

// The file IO is async: run a main loop until it is done.
const loop = new GLib.MainLoop(null, false);
let status = 1;
main().then(s => (status = s), e => logError(e)).finally(() => loop.quit());
loop.run();
imports.system.exit(status);
