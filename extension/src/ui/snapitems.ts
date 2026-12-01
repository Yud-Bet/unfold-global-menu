// SPDX-License-Identifier: GPL-2.0-or-later
// Items under a snap app's name in the panel that load the GTK module into it or stop that.

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {disableSnapModule, enableSnapModule, snapModuleState} from '../snapsetup.ts';
import type {LabelItems} from './menubar.ts';

async function run(change: () => Promise<void>, done: string): Promise<void> {
    try {
        await change();
        Main.notify('Unfold Global Menu', done);
    } catch (e) {
        console.error('unfold-global-menu: snap module setup failed', e);
        Main.notify('Unfold Global Menu', `The change failed: ${e instanceof Error ? e.message : e}`);
    }
}

// Offered only while the app shows no menu: the user knows whether it has a menu bar, we do not.
export const snapLabelItems: LabelItems = state => {
    const {win} = state;
    const snap = win.snap;
    if (!snap || state.kind === 'loading')
        return [];
    switch (snapModuleState(snap)) {
    case 'missing':
        return [];
    case 'off':
        return state.kind === 'none'
            ? [{label: "Show this app's menu in the top bar",
                run: () => void run(() => enableSnapModule(snap), `Restart ${win.appName} to show its menu in the top bar.`)}]
            : [];
    case 'on':
        return [
            ...(state.kind === 'none' ? [{label: `Restart ${win.appName} to show its menu`, run: null}] : []),
            {label: "Stop showing this app's menu here",
                run: () => void run(() => disableSnapModule(snap), `Restart ${win.appName} to get its own menu bar back.`)},
        ];
    }
};
