// SPDX-License-Identifier: GPL-2.0-or-later
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {convertLayout, type DbusLayout} from '../src/dbusmenuconvert.ts';

const layout: DbusLayout[] = [
    [1, {label: '_File', 'children-display': 'submenu'}, [
        [2, {type: 'separator'}, []],
        [3, {label: 'New _Tab', shortcut: [['Control', 't']]}, []],
        [4, {type: 'separator'}, []],
        [5, {type: 'separator'}, []],
        [6, {label: 'Hidden', visible: false}, []],
        [7, {label: 'Bookmarks Bar', 'toggle-type': 'checkmark', 'toggle-state': 1}, []],
        [8, {label: 'Disabled', enabled: false}, []],
        [9, {type: 'separator'}, []],
    ]],
    [10, {label: 'History', 'children-display': 'submenu'}, []],
    [11, {label: 'Mode', 'toggle-type': 'radio', 'toggle-state': 0}, []],
];

test('dbusmenu layouts convert to submenus, toggles and cleaned separators', () => {
    assert.deepEqual(convertLayout(layout), [
        {kind: 'submenu', id: '1', label: 'File', enabled: true, children: [
            {kind: 'action', id: '3', label: 'New Tab', enabled: true, toggle: null, accel: 'Ctrl+T'},
            {kind: 'separator', id: '4'},
            {kind: 'action', id: '7', label: 'Bookmarks Bar', enabled: true, toggle: {type: 'check', on: true}, accel: null},
            {kind: 'action', id: '8', label: 'Disabled', enabled: false, toggle: null, accel: null},
        ]},
        {kind: 'submenu', id: '10', label: 'History', enabled: true, children: []},
        {kind: 'action', id: '11', label: 'Mode', enabled: true, toggle: {type: 'radio', on: false}, accel: null},
    ]);
});

test('empty submenus are found at every depth, filled ones are not', async () => {
    const {convertLayout, emptySubmenus} = await import('../src/dbusmenuconvert.ts');
    const sub = (id: number, label: string, children: unknown[] = []) => [id, {'children-display': 'submenu', label}, children];
    const leaf = (id: number, label: string) => [id, {label}, []];
    const items = convertLayout([
        sub(1, 'File', [leaf(2, 'New'), sub(3, 'Recent')]),
        sub(4, 'Go'),
    ] as never);
    assert.deepEqual(emptySubmenus(items), ['3', '4']);
});
