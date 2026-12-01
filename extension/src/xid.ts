// SPDX-License-Identifier: GPL-2.0-or-later
// X11 window ids from Meta.Window.get_description(). Pure module.

// "0x4a00003 (Window tit)" -> 0x4a00003. Wayland descriptions ("W12") have none.
export function parseXid(description: string | null): number | null {
    const m = description?.match(/^0x([0-9a-f]+)/i);
    return m ? parseInt(m[1], 16) : null;
}

// Where a window's own dbusmenu lives when it cannot reach the AppMenu registrar (strict
// snaps): Qt's path, and the only one their AppArmor lets the shell call (uppercase hex).
export const MODULE_MENU_PREFIX = '/com/canonical/menu';

export function windowMenuPath(xid: number): string {
    return `${MODULE_MENU_PREFIX}/${xid.toString(16).toUpperCase()}`;
}
