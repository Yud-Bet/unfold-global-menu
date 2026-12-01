// SPDX-License-Identifier: GPL-2.0-or-later
// GMenuModel-shaped data -> MenuItem trees. Pure module: the gi adapters in
// sources/gmenu.ts implement these views over Gio.MenuModel and Gio.ActionGroup.

import type {MenuItem, MenuItemId, Toggle} from './model.ts';
import {formatGtkAccel, stripMnemonic} from './labels.ts';

// What the converter reads from one GMenuModel. `T` is the target value type (GLib.Variant in gi).
export interface MenuModelView<T> {
    readonly count: number;
    readonly string: (index: number, attr: 'label' | 'action' | 'accel' | 'hidden-when') => string | null;
    readonly target: (index: number) => T | null;
    readonly link: (index: number, link: 'section' | 'submenu') => MenuModelView<T> | null;
}

export interface ActionsView<T> {
    readonly exists: (action: string) => boolean;
    readonly enabled: (action: string) => boolean;
    readonly toggle: (action: string, target: T | null) => Toggle | null;
}

export interface Binding<T> {
    readonly action: string;
    readonly target: T | null;
}

export interface Converted<T> {
    readonly items: MenuItem[];
    readonly bindings: Map<MenuItemId, Binding<T>>;
}

// 'disable': show items with unexported actions greyed out (what GTK does).
// 'hide': drop them (compiled menus list actions the running app may never export).
export type MissingAction = 'disable' | 'hide';

export function convertMenu<T>(
    view: MenuModelView<T>,
    actions: ActionsView<T>,
    missing: MissingAction,
    idPrefix = '',
): Converted<T> {
    const bindings = new Map<MenuItemId, Binding<T>>();

    // Sections become runs separated by separators; empty runs disappear.
    function walk(menu: MenuModelView<T>, prefix: string): MenuItem[] {
        const runs: MenuItem[][] = [[]];
        for (let i = 0; i < menu.count; i++) {
            const id = `${prefix}${i}`;
            const section = menu.link(i, 'section');
            if (section) {
                runs.push(walk(section, `${id}.`), []);
                continue;
            }
            const item = itemAt(menu, i, id);
            if (item)
                runs[runs.length - 1].push(item);
        }
        const nonEmpty = runs.filter(run => run.length > 0);
        return nonEmpty.flatMap((run, i) =>
            i === 0 ? run : [{kind: 'separator', id: `${prefix}sep${i}` as MenuItemId} as const, ...run]);
    }

    function itemAt(menu: MenuModelView<T>, i: number, id: string): MenuItem | null {
        const label = stripMnemonic(menu.string(i, 'label') ?? '');
        const submenu = menu.link(i, 'submenu');
        if (submenu)
            return {kind: 'submenu', id: id as MenuItemId, label, enabled: true, children: walk(submenu, `${id}.`)};

        const action = menu.string(i, 'action');
        if (!action || !label)
            return null;
        const exists = actions.exists(action);
        const enabled = exists && actions.enabled(action);
        const hiddenWhen = menu.string(i, 'hidden-when');
        if ((!exists && (missing === 'hide' || hiddenWhen === 'action-missing')) ||
            (!enabled && hiddenWhen === 'action-disabled'))
            return null;

        const target = menu.target(i);
        bindings.set(id as MenuItemId, {action, target});
        const accel = menu.string(i, 'accel');
        return {
            kind: 'action',
            id: id as MenuItemId,
            label,
            enabled,
            toggle: exists ? actions.toggle(action, target) : null,
            accel: accel ? formatGtkAccel(accel) : null,
        };
    }

    return {items: walk(view, idPrefix), bindings};
}

// A menubar's top level: separators mean nothing there, and LibreOffice exports its
// whole menubar twice in sibling sections, so a repeated submenu label is dropped.
export function menubarTopLevel(items: readonly MenuItem[]): MenuItem[] {
    const seen = new Set<string>();
    return items.filter(item => {
        if (item.kind === 'separator')
            return false;
        if (seen.has(item.label))
            return false;
        seen.add(item.label);
        return true;
    });
}
