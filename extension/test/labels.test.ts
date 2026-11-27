import {test} from 'node:test';
import assert from 'node:assert/strict';
import {formatDbusShortcut, formatGtkAccel, stripMnemonic} from '../src/labels.ts';
import {parseXid} from '../src/xid.ts';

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
