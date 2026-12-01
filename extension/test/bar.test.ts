// SPDX-License-Identifier: GPL-2.0-or-later
import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {MenuItem, MenuItemId} from '../src/model.ts';
import {describeTree, topLevels} from '../src/bar.ts';

const id = (s: string) => s as MenuItemId;
const leaf = (label: string): MenuItem => ({kind: 'action', id: id(label), label, enabled: true, toggle: null, accel: null});
const sub = (label: string, children: MenuItem[]): MenuItem => ({kind: 'submenu', id: id(label), label, enabled: true, children});

test('a row of submenus stays a menu bar', () => {
    const bar = [sub('File', [leaf('Quit')]), {kind: 'separator', id: id('s')} as MenuItem, sub('Edit', [])];
    assert.deepEqual(topLevels(bar, 'App').map(t => t.label), ['File', 'Edit']);
});

test('a flat menu becomes one submenu named after the app', () => {
    const flat = [leaf('New Window'), sub('Help', [leaf('About')])];
    const tops = topLevels(flat, 'Files');
    assert.deepEqual(tops.map(t => [t.label, t.children.length]), [['Files', 2]]);
});

test('describeTree marks submenus, toggles, accels and disabled items', () => {
    const tree: MenuItem[] = [sub('View', [
        {kind: 'action', id: id('a'), label: 'Dark', enabled: true, toggle: {type: 'check', on: true}, accel: 'Ctrl+D'},
        {kind: 'separator', id: id('s')},
        {kind: 'action', id: id('b'), label: 'Basic', enabled: false, toggle: {type: 'radio', on: false}, accel: null},
    ])];
    assert.equal(describeTree(tree), 'View >\n  [x] Dark  Ctrl+D\n  ---\n  ( ) Basic (disabled)');
});
