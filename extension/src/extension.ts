import type Meta from 'gi://Meta';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import type {MenuSource} from './model.ts';
import {Controller, type Focus, type FocusTracker} from './controller.ts';
import {actionsSource} from './sources/compiled.ts';
import {dbusmenuSource} from './sources/dbusmenu.ts';
import {gmenuSource} from './sources/gmenu.ts';
import {Registrar} from './sources/registrar.ts';
import {MenuBar} from './ui/menubar.ts';
import {appWindow, readWindow} from './window.ts';

export default class GlobalMenuExtension extends Extension {
    #registrar: Registrar | null = null;
    #bar: MenuBar | null = null;
    #controller: Controller | null = null;

    enable(): void {
        const registrar = new Registrar();
        registrar.start();
        // Tried in order; the first source with a menu for the window wins.
        const sources: MenuSource[] = [dbusmenuSource(registrar), gmenuSource, actionsSource()];
        const bar = new MenuBar();
        const controller = new Controller(sources, focusTracker(), state => bar.render(state));
        registrar.onChanged(xid => {
            const state = controller.state;
            if (state.kind !== 'empty' && state.win.xid === xid)
                controller.refresh();
        });
        controller.start();
        this.#registrar = registrar;
        this.#bar = bar;
        this.#controller = controller;
    }

    disable(): void {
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
    let unmanagedId = 0;
    let listener: (() => void) | null = null;
    const show = (win: Meta.Window | null) => {
        if (win === shown)
            return;
        shown?.disconnect(unmanagedId);
        shown = win;
        unmanagedId = win?.connect('unmanaged', () => {
            show(null);
            listener?.();
        }) ?? 0;
    };
    return {
        focused: (): Focus => {
            const focusWindow = global.display.focus_window;
            if (!focusWindow && shown)
                return {kind: 'shell'};
            const win = appWindow(focusWindow);
            show(win);
            return win ? {kind: 'app', win: readWindow(win)} : {kind: 'none'};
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
    };
}
