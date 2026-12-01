// SPDX-License-Identifier: GPL-2.0-or-later
// com.canonical.dbusmenu GetLayout results -> MenuItem trees. Pure module.

import type {MenuItem, MenuItemId} from './model.ts';
import {formatDbusShortcut, stripMnemonic} from './labels.ts';

// GetLayout's (ia{sv}av) node after GLib.Variant.recursiveUnpack().
export type DbusLayout = readonly [number, Readonly<Record<string, unknown>>, readonly DbusLayout[]];

function convertNode([id, props, children]: DbusLayout): MenuItem | null {
    if (props.visible === false)
        return null;
    const itemId = String(id) as MenuItemId;
    if (props.type === 'separator')
        return {kind: 'separator', id: itemId};
    const label = stripMnemonic(typeof props.label === 'string' ? props.label : '');
    const enabled = props.enabled !== false;
    if (props['children-display'] === 'submenu' || children.length > 0)
        return {kind: 'submenu', id: itemId, label, enabled, children: convertLayout(children)};
    if (!label)
        return null;
    const toggleType = props['toggle-type'];
    const shortcut = props.shortcut;
    return {
        kind: 'action',
        id: itemId,
        label,
        enabled,
        toggle: toggleType === 'checkmark' || toggleType === 'radio'
            ? {type: toggleType === 'checkmark' ? 'check' : 'radio', on: props['toggle-state'] === 1}
            : null,
        accel: Array.isArray(shortcut) ? formatDbusShortcut(shortcut) : null,
    };
}

// Children of a layout node, with leading, trailing and doubled separators dropped.
export function convertLayout(children: readonly DbusLayout[]): MenuItem[] {
    const items: MenuItem[] = [];
    for (const child of children) {
        const item = convertNode(child);
        if (!item || (item.kind === 'separator' && (items.length === 0 || items[items.length - 1].kind === 'separator')))
            continue;
        items.push(item);
    }
    if (items[items.length - 1]?.kind === 'separator')
        items.pop();
    return items;
}

// Ids of submenus with no items yet: the ones a lazy dbusmenu app fills on AboutToShow.
export function emptySubmenus(items: readonly MenuItem[]): MenuItemId[] {
    return items.flatMap(item => item.kind !== 'submenu' ? []
        : item.children.length === 0 ? [item.id] : emptySubmenus(item.children));
}
