// SPDX-License-Identifier: GPL-2.0-or-later
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseMenus, parseXml} from '../src/menuxml.ts';

const UI = `<?xml version="1.0" encoding="UTF-8"?>
<!-- a comment with <menu> inside -->
<interface domain="demo">
  <requires lib="gtk" version="4.0"/>
  <menu id="primary_menu">
    <section>
      <item>
        <attribute name="label" translatable="yes">New _Window</attribute>
        <attribute name="action">app.new-window</attribute>
        <attribute name="accel">&lt;Primary&gt;n</attribute>
      </item>
    </section>
    <section>
      <attribute name="label">Sort</attribute>
      <item>
        <attribute name="label">By Name</attribute>
        <attribute name="action">win.sort</attribute>
        <attribute name="target" type="s">'name'</attribute>
      </item>
      <item>
        <attribute name="label"><![CDATA[By Size & Type]]></attribute>
        <attribute name="action">win.sort</attribute>
        <attribute name="target">size</attribute>
      </item>
    </section>
    <submenu>
      <attribute name="label">_Help</attribute>
      <item>
        <attribute name="label">About</attribute>
        <attribute name="action">app.about</attribute>
        <link name="submenu"><item><attribute name="label">Deep</attribute><attribute name="action">app.deep</attribute></item></link>
      </item>
    </submenu>
  </menu>
  <object class="GtkPopoverMenu"><property name="x">1</property></object>
  <menu id='context'><item><attribute name='label'>Copy</attribute></item></menu>
</interface>`;

test('parseMenus reads every <menu> with sections, submenus, links and typed attributes', () => {
    const menus = parseMenus(UI);
    assert.deepEqual(menus.map(m => m.id), ['primary_menu', 'context']);
    const [first, sort, help] = menus[0].items;
    assert.equal(first.section?.[0].attrs.label.value, 'New _Window');
    assert.equal(first.section?.[0].attrs.accel.value, '<Primary>n');
    assert.equal(sort.attrs.label.value, 'Sort');
    assert.deepEqual(sort.section?.[0].attrs.target, {type: 's', value: "'name'"});
    assert.deepEqual(sort.section?.[1].attrs.target, {type: null, value: 'size'});
    assert.equal(sort.section?.[1].attrs.label.value, 'By Size & Type');
    assert.equal(help.attrs.label.value, '_Help');
    assert.equal(help.submenu?.[0].attrs.action.value, 'app.about');
    assert.equal(help.submenu?.[0].submenu?.[0].attrs.label.value, 'Deep');
});

test('parseXml rejects malformed documents', () => {
    assert.equal(parseXml('<a><b></a>'), null);
    assert.equal(parseXml('<a>'), null);
    assert.deepEqual(parseMenus('<interface><menu id="x"'), []);
});

test('parseXml decodes numeric entities', () => {
    const doc = parseXml('<a>&#x2026;&#38;</a>');
    assert.deepEqual(doc?.children[0], {name: 'a', attrs: {}, children: ['…&']});
});
