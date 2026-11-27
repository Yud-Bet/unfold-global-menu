// The "actions" route: GTK apps with a hamburger menu export their actions but
// not the menu. Read the <menu> definitions compiled into the app's GResources,
// keep the one that best matches the exported actions, and drive it over D-Bus.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import type {MenuSource, WindowInfo} from '../model.ts';
import {parseMenus, type UiItem, type UiMenu} from '../menuxml.ts';
import {pickMenu} from '../pick.ts';
import {dbusCall} from './dbus.ts';
import {actionGroups, liveMenu} from './gmenu.ts';

const SYSTEM_LIB_DIRS = new Set(['/usr/lib/x86_64-linux-gnu', '/lib/x86_64-linux-gnu', '/usr/lib64', '/lib64', '/usr/lib', '/lib']);
const MAX_SUBPROCESSES = 8;

function run(argv: string[]): Promise<string> {
    return new Promise(resolve => {
        try {
            const proc = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            proc.communicate_utf8_async(null, null, (_p, res) => {
                try {
                    const [, stdout] = proc.communicate_utf8_finish(res);
                    resolve(proc.get_successful() ? stdout ?? '' : '');
                } catch {
                    resolve('');
                }
            });
        } catch {
            resolve('');
        }
    });
}

async function mapLimited<T, R>(inputs: readonly T[], limit: number, fn: (input: T) => Promise<R>): Promise<R[]> {
    const results: R[] = new Array(inputs.length);
    let next = 0;
    const worker = async () => {
        while (next < inputs.length) {
            const i = next++;
            results[i] = await fn(inputs[i]);
        }
    };
    await Promise.all(Array.from({length: Math.min(limit, inputs.length)}, worker));
    return results;
}

async function readText(path: string): Promise<string> {
    try {
        const [bytes] = await new Promise<[Uint8Array]>((resolve, reject) =>
            Gio.File.new_for_path(path).load_contents_async(null, (file, res) => {
                try {
                    const [, contents] = file!.load_contents_finish(res);
                    resolve([contents]);
                } catch (e) {
                    reject(e);
                }
            }));
        return new TextDecoder().decode(bytes);
    } catch {
        return '';
    }
}

// A file to scan: `read` is where to open it, `key` is what to cache it under.
interface ResourceFile {
    readonly read: string;
    readonly key: string;
}

// The executable plus the app's own shared objects; system libraries are skipped.
async function resourceFiles(pid: number): Promise<ResourceFile[]> {
    const exe = `/proc/${pid}/exe`;
    let exeTarget: string;
    try {
        exeTarget = GLib.file_read_link(exe);
    } catch {
        return [];
    }
    const libs = new Set<string>();
    for (const line of (await readText(`/proc/${pid}/maps`)).split('\n')) {
        const path = line.split(/\s+/)[5];
        if (path?.startsWith('/') && path.includes('.so') && !SYSTEM_LIB_DIRS.has(GLib.path_get_dirname(path)))
            libs.add(path);
    }
    return [{read: exe, key: exeTarget}, ...[...libs].sort().map(lib => ({read: `/proc/${pid}/root${lib}`, key: lib}))];
}

async function compiledMenus(path: string): Promise<UiMenu[]> {
    const resources = (await run(['gresource', 'list', path])).split('\n').filter(r => r.endsWith('.ui'));
    const docs = await mapLimited(resources, MAX_SUBPROCESSES, r => run(['gresource', 'extract', path, r]));
    return docs.flatMap(xml => (xml.includes('<menu') ? parseMenus(xml) : []));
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
            const [files, exported] = await Promise.all([resourceFiles(win.pid), describeAll(gtk)]);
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
