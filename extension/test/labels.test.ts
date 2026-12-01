// SPDX-License-Identifier: GPL-2.0-or-later
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {formatDbusShortcut, formatGtkAccel, stripMnemonic} from '../src/labels.ts';
import {parseXid, windowMenuPath} from '../src/xid.ts';

test('stripMnemonic removes single underscores and unescapes doubled ones', () => {
    assert.equal(stripMnemonic('_File'), 'File');
    assert.equal(stripMnemonic('Save _As…'), 'Save As…');
    assert.equal(stripMnemonic('snake__case'), 'snake_case');
    assert.equal(stripMnemonic('a___b'), 'a_b');
    assert.equal(stripMnemonic('Plain'), 'Plain');
});

test('formatGtkAccel names modifiers and capitalizes the key', () => {
    assert.equal(formatGtkAccel('<Primary><Shift>n'), 'Ctrl+Shift+N');
    assert.equal(formatGtkAccel('<Alt>Home'), 'Alt+Home');
    assert.equal(formatGtkAccel('F10'), 'F10');
    assert.equal(formatGtkAccel('<Control>'), null);
});

test('formatDbusShortcut uses the first chord', () => {
    assert.equal(formatDbusShortcut([['Control', 'Shift', 't'], ['Alt', 'x']]), 'Ctrl+Shift+T');
    assert.equal(formatDbusShortcut([]), null);
});

test('formatDbusShortcut names keys Chrome sends as control characters', () => {
    assert.equal(formatDbusShortcut([['Shift', '\u001b']]), 'Shift+Escape');
    assert.equal(formatDbusShortcut([['Control', 'Shift', '\u007f']]), 'Ctrl+Shift+Delete');
    assert.equal(formatDbusShortcut([['Control', '+']]), 'Ctrl++');
});

test('parseXid reads the hex window id from X11 descriptions only', () => {
    assert.equal(parseXid('0x4a00003 (Chromium)'), 0x4a00003);
    assert.equal(parseXid('W12'), null);
    assert.equal(parseXid(null), null);
});

test('windowMenuPath is the uppercase-hex path strict snaps may serve dbusmenu on', () => {
    assert.equal(windowMenuPath(0x480003e), '/com/canonical/menu/480003E');
});

test('keysym names of punctuation and Enter keys read as the key', () => {
    assert.equal(formatDbusShortcut([['Control', 'bracketright']]), 'Ctrl+]');
    assert.equal(formatDbusShortcut([['Control', 'Alt', 'ISO_Enter']]), 'Ctrl+Alt+Enter');
    assert.equal(formatGtkAccel('<Primary>minus'), 'Ctrl+-');
    assert.equal(formatGtkAccel('<Primary>KP_Enter'), 'Ctrl+Enter');
});
