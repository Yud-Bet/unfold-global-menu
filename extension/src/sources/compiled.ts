// SPDX-License-Identifier: GPL-2.0-or-later
// The "actions" route: GTK apps with a hamburger menu export their actions but
// not the menu. Read the <menu> definitions compiled into the app's GResources,
// keep the one that best matches the exported actions, and drive it over D-Bus.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import type {MenuSource, WindowInfo} from '../model.ts';
import {parseMenus, type UiItem, type UiMenu} from '../menuxml.ts';
import {gresourceSections, type ReadAt} from '../elf.ts';
import {pickMenu} from '../pick.ts';
import {dbusCall} from './dbus.ts';
import {actionGroups, liveMenu} from './gmenu.ts';

const SYSTEM_LIB_DIRS = new Set(['/usr/lib/x86_64-linux-gnu', '/lib/x86_64-linux-gnu', '/usr/lib64', '/lib64', '/usr/lib', '/lib']);

// Gio's async callbacks as a promise.
function promised<T>(start: (done: (source: unknown, res: Gio.AsyncResult) => void) => void, finish: (res: Gio.AsyncResult) => T): Promise<T> {
    return new Promise((resolve, reject) => start((_source, res) => {
        try {
            resolve(finish(res));
        } catch (e) {
            reject(e);
        }
    }));
}

async function readText(path: string): Promise<string> {
    try {
        const file = Gio.File.new_for_path(path);
        const [, contents] = await promised(done => file.load_contents_async(null, done), res => file.load_contents_finish(res));
        return new TextDecoder().decode(contents);
    } catch {
        return '';
    }
}

// The GResource bundles in a file, found the way `gresource` finds them (see ../elf.ts):
// an ELF's .gresource.* sections, or else the whole file as a standalone bundle.
async function resourcesIn(path: string): Promise<Gio.Resource[]> {
    let stream: Gio.FileInputStream;
    try {
        const file = Gio.File.new_for_path(path);
        stream = await promised(done => file.read_async(GLib.PRIORITY_DEFAULT, null, done), res => file.read_finish(res));
    } catch {
        return [];
    }
    try {
        const size = stream.query_info('standard::size', null).get_size();
        const readAt: ReadAt = async (offset, length) => {
            if (offset < 0 || length < 0 || offset + length > size)
                throw new Error('past end of file');
            stream.seek(offset, GLib.SeekType.SET, null);
            const out = new Uint8Array(length);
            for (let got = 0; got < length;) {
                const chunk = (await promised(done => stream.read_bytes_async(length - got, GLib.PRIORITY_DEFAULT, null, done),
                    res => stream.read_bytes_finish(res))).toArray();
                if (chunk.length === 0)
                    throw new Error('file shrank while reading');
                out.set(chunk, got);
                got += chunk.length;
            }
            return out;
        };
        const blobs = (await gresourceSections(readAt)) ?? [await readAt(0, size)];
        return blobs.flatMap(blob => {
            try {
                return [Gio.Resource.new_from_data(new GLib.Bytes(blob))];
            } catch {
                return []; // Not a GResource after all, as gresource would report and skip.
            }
        });
    } catch {
        return [];
    } finally {
        stream.close(null);
    }
}

// Every file path in a bundle, walked like `gresource list`: an entry with info is a file,
// any other is a directory; a directory that will not enumerate is skipped.
function resourcePaths(resource: Gio.Resource, dir = '/'): string[] {
    let children: string[];
    try {
        children = resource.enumerate_children(dir, Gio.ResourceLookupFlags.NONE);
    } catch {
        return [];
    }
    return children.flatMap(child => {
        const path = dir + child;
        try {
            resource.get_info(path, Gio.ResourceLookupFlags.NONE);
            return [path];
        } catch {
            return resourcePaths(resource, path);
        }
    });
}

// A file to scan: `read` is where to open it, `key` is what to cache it under.
interface ResourceFile {
    readonly read: string;
    readonly key: string;
}

// The executable, the app's own shared objects, and any standalone .gresource bundle it
// loaded (GLib maps those, as GJS, Rust and some C++ apps use); system libraries are skipped.
async function resourceFiles(pid: number | null): Promise<ResourceFile[]> {
    if (pid === null)
        return [];
    const exe = `/proc/${pid}/exe`;
    let exeTarget: string;
    try {
        exeTarget = GLib.file_read_link(exe);
    } catch {
        return [];
    }
    const files = new Set<string>();
    for (const line of (await readText(`/proc/${pid}/maps`)).split('\n')) {
        const path = line.split(/\s+/)[5];
        if (path?.startsWith('/') && (path.includes('.so') || path.endsWith('.gresource')) && !SYSTEM_LIB_DIRS.has(GLib.path_get_dirname(path)))
            files.add(path);
    }
    return [{read: exe, key: exeTarget}, ...[...files].sort().map(file => ({read: `/proc/${pid}/root${file}`, key: file}))];
}

export async function compiledMenus(path: string): Promise<UiMenu[]> {
    const decoder = new TextDecoder();
    return (await resourcesIn(path)).flatMap(resource => resourcePaths(resource)
        .filter(p => p.endsWith('.ui'))
        .flatMap(p => {
            // Read from the bundle that listed it: `gresource extract` would join every section's copy.
            let xml: string;
            try {
                xml = decoder.decode(resource.lookup_data(p, Gio.ResourceLookupFlags.NONE).toArray());
            } catch {
                return []; // A corrupt compressed entry; gresource prints nothing for it either.
            }
            return xml.includes('<menu') ? parseMenus(xml) : [];
        }));
}

function attrValue(attr: {type: string | null; value: string}): GLib.Variant {
    return attr.type ? GLib.Variant.parse(new GLib.VariantType(attr.type), attr.value, null, null) : new GLib.Variant('s', attr.value);
}

function toGioMenu(items: readonly UiItem[]): Gio.Menu {
    const menu = new Gio.Menu();
    for (const item of items) {
        const entry = new Gio.MenuItem();
        for (const [name, attr] of Object.entries(item.attrs)) {
            try {
                entry.set_attribute_value(name, attrValue(attr));
            } catch {
                // An unparsable typed attribute; GTK would refuse the whole .ui, we drop the attribute.
            }
        }
        if (item.section)
            entry.set_section(toGioMenu(item.section));
        if (item.submenu)
            entry.set_submenu(toGioMenu(item.submenu));
        menu.append_item(entry);
    }
    return menu;
}

// The process whose files hold the window's menus. When Mutter does not know it, the process
// behind the window's D-Bus connection; only then, as a Flatpak app's connection is its proxy's.
async function menuPid(win: WindowInfo, gtk: NonNullable<WindowInfo['gtk']>): Promise<number | null> {
    if (win.pid !== null)
        return win.pid;
    try {
        const reply = await dbusCall(Gio.DBus.session, 'org.freedesktop.DBus', '/org/freedesktop/DBus',
            'org.freedesktop.DBus', 'GetConnectionUnixProcessID', new GLib.Variant('(s)', [gtk.busName]), '(u)');
        return (reply.deepUnpack() as [number])[0];
    } catch {
        return null;
    }
}

// "app.quit", "win.new-tab", ... as the app exports them right now.
async function describeAll(gtk: NonNullable<WindowInfo['gtk']>): Promise<Set<string>> {
    const exported = new Set<string>();
    for (const [prefix, path] of [['app', gtk.applicationPath], ['win', gtk.windowPath]] as const) {
        if (!path)
            continue;
        try {
            const reply = await dbusCall(Gio.DBus.session, gtk.busName, path, 'org.gtk.Actions', 'DescribeAll', null,
                '(a{s(bgav)})');
            for (const name of Object.keys((reply.deepUnpack() as [Record<string, unknown>])[0]))
                exported.add(`${prefix}.${name}`);
        } catch {
            // No action group at this path (LibreOffice has none at its application path).
        }
    }
    return exported;
}

export function actionsSource(): MenuSource {
    const cache = new Map<string, Promise<UiMenu[]>>();
    const menusOf = (file: ResourceFile) => {
        let menus = cache.get(file.key);
        if (!menus) {
            menus = compiledMenus(file.read);
            cache.set(file.key, menus);
        }
        return menus;
    };

    return {
        name: 'actions',
        async resolve(win) {
            const gtk = win.gtk;
            if (!gtk || (!gtk.applicationPath && !gtk.windowPath))
                return null;
            const groups = actionGroups(gtk);
            // Our DescribeAll replies after the groups' own (one connection, in order), so the
            // groups are loaded by the time it resolves; no timer to race against.
            const [files, exported] = await Promise.all([menuPid(win, gtk).then(resourceFiles), describeAll(gtk)]);
            const menus = (await Promise.all(files.map(menusOf))).flat();
            const picked = pickMenu(menus, action => exported.has(action));
            if (!picked)
                return null;
            const menu = liveMenu('actions', [{label: null, model: toGioMenu(picked.items)}], groups, 'hide');
            await menu.settled();
            if (menu.items().length === 0) {
                menu.destroy();
                return null;
            }
            return menu;
        },
    };
}
