// SPDX-License-Identifier: GPL-2.0-or-later
// Reading WindowInfo from Meta.Window, once, at the boundary.

import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import type {WindowId, WindowInfo} from './model.ts';
import {parseXid} from './xid.ts';
import {parseSnapName} from './snap.ts';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const APP_WINDOW_TYPES = new Set([
    Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG, Meta.WindowType.UTILITY,
]);

// Dialogs carry no menu of their own; macOS shows the owning window's menu.
function rootWindow(win: Meta.Window): Meta.Window {
    let root = win;
    for (let parent = root.get_transient_for(); parent; parent = parent.get_transient_for())
        root = parent;
    return root;
}

// The window whose menu the bar shows for `focused`, or null for a non-app window.
export function appWindow(focused: Meta.Window | null): Meta.Window | null {
    return focused && APP_WINDOW_TYPES.has(focused.get_window_type()) ? rootWindow(focused) : null;
}

// Read on first use: extensions create no GObjects before enable().
let shellPid = 0;

// The app's process, or null when Mutter does not know it: it reports -1, or, for a client that
// reached it through a socket of the shell's own (Nautilus 48 does), the shell's pid.
function appPid(win: Meta.Window): number | null {
    const pid = win.get_pid();
    shellPid ||= new Gio.Credentials().get_unix_pid();
    return pid > 0 && pid !== shellPid ? pid : null;
}

function snapOf(pid: number | null): string | null {
    if (pid === null)
        return null;
    try {
        return parseSnapName(new TextDecoder().decode(GLib.file_get_contents(`/proc/${pid}/cgroup`)[1]));
    } catch {
        return null; // the process is gone
    }
}

export function readWindow(win: Meta.Window): WindowInfo {
    const busName = win.get_gtk_unique_bus_name();
    const app = Shell.WindowTracker.get_default().get_window_app(win);
    const pid = appPid(win);
    return {
        id: win.get_id() as WindowId,
        pid,
        snap: snapOf(pid),
        xid: win.get_client_type() === Meta.WindowClientType.X11 ? parseXid(win.get_description()) : null,
        wmClass: win.get_wm_class(),
        appName: app?.get_name() ?? win.get_wm_class() ?? win.get_title() ?? '',
        gtk: busName
            ? {
                busName,
                menubarPath: win.get_gtk_menubar_object_path(),
                appMenuPath: win.get_gtk_app_menu_object_path(),
                applicationPath: win.get_gtk_application_object_path(),
                windowPath: win.get_gtk_window_object_path(),
            }
            : null,
    };
}
