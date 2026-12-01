// SPDX-License-Identifier: GPL-2.0-or-later
// Choosing which compiled <menu> stands in for an app's menu bar. Pure module.

import type {UiItem, UiMenu} from './menuxml.ts';

const PREFERRED_ID = /(app|primary|main)[-_]?menu/i;
const SKIPPED_ID = /context|popup|selection/i;
const MIN_ITEMS = 3;
const MIN_EXPORTED_SHARE = 0.5;

// Actions of every leaf item, sections and submenus included.
export function menuActions(items: readonly UiItem[]): string[] {
    return items.flatMap(item => [
        ...(item.attrs.action && item.attrs.label ? [item.attrs.action.value] : []),
        ...menuActions(item.section ?? []),
        ...menuActions(item.submenu ?? []),
    ]);
}

// The best menu whose actions the window actually exports, or null.
export function pickMenu(menus: readonly UiMenu[], isExported: (action: string) => boolean): UiMenu | null {
    const scored = menus.flatMap(menu => {
        if (menu.id !== null && SKIPPED_ID.test(menu.id))
            return [];
        const actions = menuActions(menu.items);
        const exported = actions.filter(isExported).length;
        if (actions.length < MIN_ITEMS || exported / actions.length < MIN_EXPORTED_SHARE)
            return [];
        return [{menu, preferred: menu.id !== null && PREFERRED_ID.test(menu.id), exported}];
    });
    scored.sort((a, b) => Number(b.preferred) - Number(a.preferred) || b.exported - a.exported);
    return scored[0]?.menu ?? null;
}
