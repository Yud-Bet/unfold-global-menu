// SPDX-License-Identifier: GPL-2.0-or-later
// Turning a menu tree into panel top-level entries, and logging it. Pure module.

import type {MenuItem, MenuItemId} from './model.ts';

export type TopLevel = Extract<MenuItem, {kind: 'submenu'}>;

export const APP_ROOT = 'app-root' as MenuItemId;

// A menu bar is a row of submenus. A flat menu (a hamburger menu, an app menu)
// becomes one submenu named after the app, the way macOS shows the app menu.
export function topLevels(items: readonly MenuItem[], appName: string): TopLevel[] {
    const content = items.filter(item => item.kind !== 'separator');
    if (content.every(item => item.kind === 'submenu'))
        return content as TopLevel[];
    return [{kind: 'submenu', id: APP_ROOT, label: appName, enabled: true, children: items}];
}

// One line per item, indented by depth: "File", "  [x] Show Toolbar", "  ---".
export function describeTree(items: readonly MenuItem[], depth = 0): string {
    const pad = '  '.repeat(depth);
    return items.map(item => {
        if (item.kind === 'separator')
            return `${pad}---`;
        const off = item.enabled ? '' : ' (disabled)';
        if (item.kind === 'submenu')
            return [`${pad}${item.label} >${off}`, describeTree(item.children, depth + 1)].filter(Boolean).join('\n');
        const mark = item.toggle ? (item.toggle.type === 'check' ? (item.toggle.on ? '[x] ' : '[ ] ') : (item.toggle.on ? '(*) ' : '( ) ')) : '';
        return `${pad}${mark}${item.label}${item.accel ? `  ${item.accel}` : ''}${off}`;
    }).join('\n');
}
