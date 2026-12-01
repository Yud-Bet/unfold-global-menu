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
print(`state: ${snapModuleState(snap)}`);
if (snapModuleState(snap) === 'missing')
    imports.system.exit(1);
enableSnapModule(snap);
print(`after enable: ${snapModuleState(snap)}`);
ls();
const [, entry] = GLib.spawn_command_line_sync(`sh -c "grep -h '^Exec=\\|^X-Global' ${GLib.get_user_data_dir()}/applications/*.desktop"`);
print(new TextDecoder().decode(entry).trim());
refreshSnapModules();
disableSnapModule(snap);
print(`after disable: ${snapModuleState(snap)}`);
ls();
