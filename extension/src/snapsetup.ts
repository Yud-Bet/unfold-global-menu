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

// Gio's async calls as promises: shell code must not block on file IO.
function finished<T>(start: (done: Gio.AsyncReadyCallback) => void, finish: (res: Gio.AsyncResult) => T): Promise<T> {
    return new Promise((resolve, reject) => {
        start((_source, res) => {
            try {
                resolve(finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

const PRIORITY = GLib.PRIORITY_DEFAULT;

async function children(dir: string, cancellable: Gio.Cancellable | null = null): Promise<string[]> {
    const file = Gio.File.new_for_path(dir);
    let iter: Gio.FileEnumerator;
    try {
        iter = await finished(done => file.enumerate_children_async('standard::name', Gio.FileQueryInfoFlags.NONE,
            PRIORITY, cancellable, done), res => file.enumerate_children_finish(res));
    } catch {
        return []; // no such folder
    }
    const names: string[] = [];
    for (;;) {
        const infos = await finished(done => iter.next_files_async(64, PRIORITY, cancellable, done),
            res => iter.next_files_finish(res));
        if (infos.length === 0)
            break;
        names.push(...infos.map(info => info.get_name()));
    }
    await finished(done => iter.close_async(PRIORITY, cancellable, done), res => iter.close_finish(res));
    return names;
}

async function readBytes(path: string, cancellable: Gio.Cancellable | null = null): Promise<Uint8Array> {
    const file = Gio.File.new_for_path(path);
    return (await finished(done => file.load_contents_async(cancellable, done), res => file.load_contents_finish(res)))[1];
}

async function read(path: string): Promise<string> {
    return new TextDecoder().decode(await readBytes(path));
}

async function write(path: string, contents: Uint8Array | string, cancellable: Gio.Cancellable | null = null): Promise<void> {
    const file = Gio.File.new_for_path(path);
    const bytes = new GLib.Bytes(typeof contents === 'string' ? new TextEncoder().encode(contents) : contents);
    await finished(done => file.replace_contents_bytes_async(bytes, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION,
        cancellable, done), res => file.replace_contents_finish(res));
}

async function remove(path: string): Promise<void> {
    const file = Gio.File.new_for_path(path);
    try {
        await finished(done => file.delete_async(PRIORITY, null, done), res => file.delete_finish(res));
    } catch (e) {
        if (!(e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)))
            throw e;
    }
}

// Replace by rename: a running app keeps its mapping of the old file instead of crashing.
async function copyByRename(from: string, to: string, cancellable: Gio.Cancellable | null = null): Promise<void> {
    const tmp = `${to}.new`;
    await write(tmp, await readBytes(from, cancellable), cancellable);
    Gio.File.new_for_path(tmp).move(Gio.File.new_for_path(to), Gio.FileCopyFlags.OVERWRITE, null, null); // one rename(2)
}

async function sameFile(a: string, b: string, cancellable: Gio.Cancellable | null): Promise<boolean> {
    const attrs = 'standard::size,time::modified';
    const [x, y] = await Promise.all([a, b].map(path => {
        const file = Gio.File.new_for_path(path);
        return finished(done => file.query_info_async(attrs, Gio.FileQueryInfoFlags.NONE, PRIORITY, cancellable, done),
            res => file.query_info_finish(res));
    }));
    return x.get_size() === y.get_size() && x.get_modification_date_time()!.compare(y.get_modification_date_time()!) <= 0;
}

export function snapModuleState(snap: string): SnapModuleState {
    if (exists(`${snapDir(snap)}/${MODULE}`))
        return 'on';
    return systemModule() ? 'off' : 'missing';
}

export async function enableSnapModule(snap: string): Promise<void> {
    const module = systemModule();
    if (!module)
        throw new Error('the unfold-global-menu-gtk-module package is not installed');
    const dir = snapDir(snap);
    GLib.mkdir_with_parents(dir, 0o755);
    await copyByRename(module, `${dir}/${MODULE}`);
    const launcher = `${dir}/launch`;
    await write(launcher,
        `#!/bin/sh\nGTK_MODULES="${dir}/${MODULE}\${GTK_MODULES:+:$GTK_MODULES}" exec /snap/bin/"$@"\n`);
    GLib.chmod(launcher, 0o755);
    GLib.mkdir_with_parents(overridesDir(), 0o755);
    for (const name of (await children(SNAPD_ENTRIES)).filter(n => n.startsWith(`${snap}_`) && n.endsWith('.desktop')))
        await write(`${overridesDir()}/${name}`, rewriteDesktopEntry(await read(`${SNAPD_ENTRIES}/${name}`), launcher, snap));
}

export async function disableSnapModule(snap: string): Promise<void> {
    for (const name of (await children(overridesDir())).filter(n => n.startsWith(`${snap}_`))) {
        const path = `${overridesDir()}/${name}`;
        if ((await read(path)).includes(`\n${OVERRIDE_KEY}=${snap}\n`))
            await remove(path);
    }
    const dir = snapDir(snap);
    for (const name of [MODULE, 'launch'])
        await remove(`${dir}/${name}`);
    await remove(dir);
}

// After the package updates, give every snap that loads the module the new copy.
export async function refreshSnapModules(cancellable: Gio.Cancellable | null = null): Promise<void> {
    const module = systemModule();
    if (!module)
        return;
    for (const snap of await children(`${GLib.get_home_dir()}/snap`, cancellable)) {
        const copy = `${snapDir(snap)}/${MODULE}`;
        try {
            if (exists(copy) && !await sameFile(module, copy, cancellable))
                await copyByRename(module, copy, cancellable);
        } catch (e) {
            if (e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                return;
            console.error(`unfold-global-menu: cannot refresh the menu module of ${snap}`, e);
        }
    }
}
