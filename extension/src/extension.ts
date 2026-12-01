// SPDX-License-Identifier: GPL-2.0-or-later
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import type Meta from 'gi://Meta';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import type {MenuSource, WindowId} from './model.ts';
import {Controller, type Focus, type FocusTracker} from './controller.ts';
import {actionsSource} from './sources/compiled.ts';
import {dbusmenuSource} from './sources/dbusmenu.ts';
import {gmenuSource} from './sources/gmenu.ts';
import {Registrar} from './sources/registrar.ts';
import {MenuBar} from './ui/menubar.ts';
import {snapLabelItems} from './ui/snapitems.ts';
import {refreshSnapModules} from './snapsetup.ts';
import {appWindow, readWindow} from './window.ts';

export default class UnfoldGlobalMenuExtension extends Extension {
    #registrar: Registrar | null = null;
    #bar: MenuBar | null = null;
    #controller: Controller | null = null;
    #refresh: Gio.Cancellable | null = null;

    enable(): void {
        const registrar = new Registrar();
        registrar.start();
        // Tried in order; the first source with a menu for the window wins.
        const sources: MenuSource[] = [dbusmenuSource(registrar), gmenuSource, actionsSource()];
        const refresh = new Gio.Cancellable();
        refreshSnapModules(refresh).catch(e => {
            if (!(e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)))
                console.error('unfold-global-menu: cannot refresh the snap menu modules', e);
        });
        const bar = new MenuBar(snapLabelItems);
        const controller = new Controller(sources, focusTracker(), state => bar.render(state));
        registrar.onChanged(xid => controller.invalidate(win => win.xid === xid));
        controller.start();
        this.#registrar = registrar;
        this.#bar = bar;
        this.#controller = controller;
        this.#refresh = refresh;
    }

    disable(): void {
        this.#refresh?.cancel();
        this.#refresh = null;
        this.#controller?.stop();
        this.#bar?.destroy();
        this.#registrar?.stop();
        this.#controller = null;
        this.#bar = null;
        this.#registrar = null;
    }
}

// On X11 a panel menu's modal grab clears focus_window while the app stays open; that is
// 'shell' focus. The shown window's 'unmanaged' signal turns it into 'none' once the app closes.
function focusTracker(): FocusTracker {
    let shown: Meta.Window | null = null;
    let shownIds: number[] = [];
    let listener: (() => void) | null = null;
    // Every app window `focused` returned, so its close reaches `closed`.
    const tracked = new Map<Meta.Window, number>();
    let closed: ((id: WindowId) => void) | null = null;
    const track = (win: Meta.Window) => {
        if (tracked.has(win))
            return;
        const id = win.get_id() as WindowId;
        tracked.set(win, win.connect('unmanaged', () => {
            win.disconnect(tracked.get(win)!);
            tracked.delete(win);
            closed?.(id);
        }));
    };
    const show = (win: Meta.Window | null) => {
        if (win === shown)
            return;
        for (const id of shownIds)
            shown?.disconnect(id);
        shown = win;
        shownIds = win
            ? [
                win.connect('unmanaged', () => {
                    show(null);
                    listener?.();
                }),
                // The GTK module sets _GTK_UNIQUE_BUS_NAME when the menu bar maps, which for
                // SWT apps such as DBeaver is after the window took focus: resolve again.
                win.connect('notify::gtk-unique-bus-name', () => listener?.()),
            ]
            : [];
    };
    return {
        focused: (): Focus => {
            const focusWindow = global.display.focus_window;
            if (!focusWindow && shown)
                return {kind: 'shell'};
            const win = appWindow(focusWindow);
            show(win);
            if (!win)
                return {kind: 'none'};
            track(win);
            return {kind: 'app', win: readWindow(win)};
        },
        onChanged: changed => {
            listener = changed;
            // Focus coming back to the window already shown (a menu closing, a dialog of the
            // same app) changes nothing; only registrar updates re-resolve that window.
            const id = global.display.connect('notify::focus-window', () => {
                const focusWindow = global.display.focus_window;
                if (shown && (!focusWindow || appWindow(focusWindow) === shown))
                    return;
                changed();
            });
            return () => {
                global.display.disconnect(id);
                show(null);
                listener = null;
            };
        },
        onClosed: listener => {
            closed = listener;
            return () => {
                for (const [win, id] of tracked)
                    win.disconnect(id);
                tracked.clear();
                closed = null;
            };
        },
    };
}
