// SPDX-License-Identifier: GPL-2.0-or-later
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {convertMenu, type ActionsView, type MenuModelView} from '../src/gmenuconvert.ts';

type Spec = {label?: string; action?: string; target?: string; accel?: string; hidden?: string; section?: Spec[]; submenu?: Spec[]};

function view(specs: Spec[]): MenuModelView<string> {
    return {
        count: specs.length,
        string: (i, attr) => ({label: specs[i].label, action: specs[i].action, accel: specs[i].accel, 'hidden-when': specs[i].hidden})[attr] ?? null,
        target: i => specs[i].target ?? null,
        link: (i, link) => (specs[i][link] ? view(specs[i][link]!) : null),
    };
}

// Actions: app.quit (stateless), win.dark (boolean state on), win.mode (state "basic"), app.off (disabled).
const actions: ActionsView<string> = {
    exists: a => ['app.quit', 'win.dark', 'win.mode', 'app.off'].includes(a),
    enabled: a => a !== 'app.off',
    toggle: (a, target) => a === 'win.dark' ? {type: 'check', on: true}
        : a === 'win.mode' ? {type: 'radio', on: target === 'basic'} : null,
};

const MENU: Spec[] = [
    {label: '_File', submenu: [
        {section: [{label: '_Quit', action: 'app.quit', accel: '<Primary>q'}]},
        {section: []},
        {section: [{label: 'Dark', action: 'win.dark'}, {label: 'Off', action: 'app.off'}]},
    ]},
    {label: 'Mode', submenu: [
        {label: 'Basic', action: 'win.mode', target: 'basic'},
        {label: 'Advanced', action: 'win.mode', target: 'advanced'},
        {label: 'Gone', action: 'win.gone'},
        {label: 'Hidden', action: 'app.off', hidden: 'action-disabled'},
    ]},
];

test('sections flatten into separator-delimited runs, with toggles and accels', () => {
    const {items} = convertMenu(view(MENU), actions, 'disable');
    assert.deepEqual(items[0], {kind: 'submenu', id: '0', label: 'File', enabled: true, children: [
        {kind: 'action', id: '0.0.0', label: 'Quit', enabled: true, toggle: null, accel: 'Ctrl+Q'},
        {kind: 'separator', id: '0.sep1'},
        {kind: 'action', id: '0.2.0', label: 'Dark', enabled: true, toggle: {type: 'check', on: true}, accel: null},
        {kind: 'action', id: '0.2.1', label: 'Off', enabled: false, toggle: null, accel: null},
    ]});
});

test('radio targets, missing actions disabled or hidden, hidden-when honored', () => {
    const disabled = convertMenu(view(MENU), actions, 'disable').items[1];
    assert.equal(disabled.kind, 'submenu');
    assert.deepEqual(disabled.kind === 'submenu' && disabled.children.map(c => c.kind === 'action' && [c.label, c.enabled, c.toggle?.on ?? null]),
        [['Basic', true, true], ['Advanced', true, false], ['Gone', false, null]]);
    const hidden = convertMenu(view(MENU), actions, 'hide').items[1];
    assert.deepEqual(hidden.kind === 'submenu' && hidden.children.map(c => c.kind === 'action' && c.label), ['Basic', 'Advanced']);
});

test('bindings map item ids back to action and target', () => {
    const {bindings} = convertMenu(view(MENU), actions, 'disable', 'm');
    assert.deepEqual(bindings.get('m1.1' as never), {action: 'win.mode', target: 'advanced'});
    assert.deepEqual(bindings.get('m0.0.0' as never), {action: 'app.quit', target: null});
});

test('menubar top level drops separators and repeated submenus', async () => {
    const {menubarTopLevel} = await import('../src/gmenuconvert.ts');
    const sub = (id: string, label: string) => ({kind: 'submenu', id, label, enabled: true, children: []}) as never;
    const items = [sub('a', 'File'), sub('b', 'Help'), {kind: 'separator', id: 's'} as never, sub('c', 'File'), sub('d', 'Help')];
    assert.deepEqual(menubarTopLevel(items).map(i => (i as {id: string}).id), ['a', 'b']);
});
