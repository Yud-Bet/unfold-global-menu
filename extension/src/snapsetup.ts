// SPDX-License-Identifier: GPL-2.0-or-later
// Loading the GTK module (gtk-module/, from the unfold-global-menu-gtk-module package) into a
// strictly confined snap. The session's GTK_MODULES cannot reach it: a strict snap may map
// code only from ~/snap/<name>/, so each snap gets its own copy of the module and a
// desktop entry override whose launcher adds that copy to GTK_MODULES.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {OVERRIDE_KEY, rewriteDesktopEntry} from './snap.ts';

const MODULE = 'libunfold-global-menu-gtk-module.so';
const SYSTEM_MODULE_DIRS = ['/usr/lib/x86_64-linux-gnu', '/usr/lib/aarch64-linux-gnu', '/usr/lib64', '/usr/lib']
    .map(dir => `${dir}/gtk-3.0/modules`);
const SNAPD_ENTRIES = '/var/lib/snapd/desktop/applications';

// 'missing': the module package is not installed. 'off'/'on': whether this snap loads it.
export type SnapModuleState = 'missing' | 'off' | 'on';

function exists(path: string): boolean {
    return GLib.file_test(path, GLib.FileTest.EXISTS);
}

function snapDir(snap: string): string {
    return `${GLib.get_home_dir()}/snap/${snap}/common/unfold-global-menu`;
}

function overridesDir(): string {
    return `${GLib.get_user_data_dir()}/applications`;
}

function systemModule(): string | null {
    return SYSTEM_MODULE_DIRS.map(dir => `${dir}/${MODULE}`).find(exists) ?? null;
}

function children(dir: string): string[] {
    try {
        const names: string[] = [];
        const iter = Gio.File.new_for_path(dir).enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
        for (let info = iter.next_file(null); info; info = iter.next_file(null))
            names.push(info.get_name());
        iter.close(null);
        return names;
    } catch {
        return [];
    }
}

function read(path: string): string {
    return new TextDecoder().decode(GLib.file_get_contents(path)[1]);
}

// Replace by rename: a running app keeps its mapping of the old file instead of crashing.
function copyByRename(from: string, to: string): void {
    const tmp = Gio.File.new_for_path(`${to}.new`);
    Gio.File.new_for_path(from).copy(tmp, Gio.FileCopyFlags.OVERWRITE, null, null);
    tmp.move(Gio.File.new_for_path(to), Gio.FileCopyFlags.OVERWRITE, null, null);
}

function sameFile(a: string, b: string): boolean {
    const attrs = 'standard::size,time::modified';
    const [x, y] = [a, b].map(p => Gio.File.new_for_path(p).query_info(attrs, Gio.FileQueryInfoFlags.NONE, null));
    return x.get_size() === y.get_size() && x.get_modification_date_time()!.compare(y.get_modification_date_time()!) <= 0;
}

export function snapModuleState(snap: string): SnapModuleState {
    if (exists(`${snapDir(snap)}/${MODULE}`))
        return 'on';
    return systemModule() ? 'off' : 'missing';
}

export function enableSnapModule(snap: string): void {
    const module = systemModule();
    if (!module)
        throw new Error('the unfold-global-menu-gtk-module package is not installed');
    const dir = snapDir(snap);
    GLib.mkdir_with_parents(dir, 0o755);
    copyByRename(module, `${dir}/${MODULE}`);
    const launcher = `${dir}/launch`;
    GLib.file_set_contents(launcher,
        `#!/bin/sh\nGTK_MODULES="${dir}/${MODULE}\${GTK_MODULES:+:$GTK_MODULES}" exec /snap/bin/"$@"\n`);
    GLib.chmod(launcher, 0o755);
    GLib.mkdir_with_parents(overridesDir(), 0o755);
    for (const name of children(SNAPD_ENTRIES).filter(n => n.startsWith(`${snap}_`) && n.endsWith('.desktop')))
        GLib.file_set_contents(`${overridesDir()}/${name}`, rewriteDesktopEntry(read(`${SNAPD_ENTRIES}/${name}`), launcher, snap));
}

export function disableSnapModule(snap: string): void {
    for (const name of children(overridesDir()).filter(n => n.startsWith(`${snap}_`))) {
        const path = `${overridesDir()}/${name}`;
        if (read(path).includes(`\n${OVERRIDE_KEY}=${snap}\n`))
            GLib.unlink(path);
    }
    const dir = snapDir(snap);
    for (const name of [MODULE, 'launch'])
        GLib.unlink(`${dir}/${name}`);
    GLib.rmdir(dir);
}

// After the package updates, give every snap that loads the module the new copy.
export function refreshSnapModules(): void {
    const module = systemModule();
    if (!module)
        return;
    for (const snap of children(`${GLib.get_home_dir()}/snap`)) {
        const copy = `${snapDir(snap)}/${MODULE}`;
        try {
            if (exists(copy) && !sameFile(module, copy))
                copyByRename(module, copy);
        } catch (e) {
            console.error(`unfold-global-menu: cannot refresh the menu module of ${snap}`, e);
        }
    }
}
