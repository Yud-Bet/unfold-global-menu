// SPDX-License-Identifier: GPL-2.0-or-later
import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {UiItem, UiMenu} from '../src/menuxml.ts';
import {pickMenu} from '../src/pick.ts';

const item = (action: string): UiItem => ({
    attrs: {label: {type: null, value: action}, action: {type: null, value: action}}, section: null, submenu: null,
});
const menu = (id: string | null, ...actions: string[]): UiMenu => ({id, items: actions.map(item)});
const exported = (...names: string[]) => (a: string) => names.includes(a);

test('a preferred id wins over a menu with more exported actions', () => {
    const big = menu('view_menu', 'win.a', 'win.b', 'win.c', 'win.d');
    const app = menu('app-menu', 'app.x', 'app.y', 'app.z');
    assert.equal(pickMenu([big, app], exported('win.a', 'win.b', 'win.c', 'win.d', 'app.x', 'app.y', 'app.z')), app);
});

test('context, popup and selection menus are never picked', () => {
    const menus = [menu('context_menu', 'a', 'b', 'c'), menu('popup', 'a', 'b', 'c'), menu('selection-menu', 'a', 'b', 'c')];
    assert.equal(pickMenu(menus, () => true), null);
});

test('menus need at least 3 items and half of their actions exported', () => {
    assert.equal(pickMenu([menu('main_menu', 'a', 'b')], () => true), null);
    assert.equal(pickMenu([menu('main_menu', 'a', 'b', 'c', 'd', 'e')], exported('a', 'b')), null);
    const ok = menu(null, 'a', 'b', 'c', 'd');
    assert.equal(pickMenu([ok], exported('a', 'b')), ok);
});

test('among unpreferred menus the one with most exported actions wins', () => {
    const small = menu('one', 'a', 'b', 'c');
    const large = menu('two', 'a', 'b', 'c', 'd');
    assert.equal(pickMenu([small, large], () => true), large);
});

test('items in sections and submenus count', () => {
    const nested: UiMenu = {id: 'primary_menu', items: [
        {attrs: {}, section: [item('a'), item('b')], submenu: null},
        {attrs: {label: {type: null, value: 'More'}}, section: null, submenu: [item('c')]},
    ]};
    assert.equal(pickMenu([nested], () => true), nested);
});
