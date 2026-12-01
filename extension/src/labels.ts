// SPDX-License-Identifier: GPL-2.0-or-later
// Label and accelerator text. Pure module.

// "_File" -> "File", "Save __As" -> "Save _As".
export function stripMnemonic(label: string): string {
    return label.replace(/_(_?)/g, (_m, escaped: string) => escaped);
}

const MODIFIERS: Readonly<Record<string, string>> = {
    primary: 'Ctrl',
    control: 'Ctrl',
    ctrl: 'Ctrl',
    ctl: 'Ctrl',
    shift: 'Shift',
    alt: 'Alt',
    mod1: 'Alt',
    super: 'Super',
    meta: 'Meta',
};

// Keys Chrome's dbusmenu sends as the character itself rather than a keysym name.
const CHARACTER_KEYS: Readonly<Record<string, string>> = {
    '\b': 'BackSpace',
    '\t': 'Tab',
    '\r': 'Return',
    '\u001b': 'Escape',
    ' ': 'Space',
    '\u007f': 'Delete',
};

// X keysym names that read better as the key itself (GTK accels and SWT shortcuts use them).
const KEYSYM_KEYS: Readonly<Record<string, string>> = {
    Return: 'Enter', ISO_Enter: 'Enter', KP_Enter: 'Enter',
    minus: '-', plus: '+', equal: '=', comma: ',', period: '.', slash: '/', backslash: '\\',
    semicolon: ';', apostrophe: "'", grave: '`', bracketleft: '[', bracketright: ']',
    KP_Add: '+', KP_Subtract: '-', KP_Multiply: '*', KP_Divide: '/',
};

function keyName(key: string): string {
    return CHARACTER_KEYS[key] ?? KEYSYM_KEYS[key] ??
        (key.length === 1 ? key.toUpperCase() : key.charAt(0).toUpperCase() + key.slice(1));
}

// GTK accelerator ("<Primary><Shift>n") -> "Ctrl+Shift+N".
export function formatGtkAccel(accel: string): string | null {
    const mods: string[] = [];
    const rest = accel.replace(/<([^>]+)>/g, (_m, mod: string) => {
        mods.push(MODIFIERS[mod.toLowerCase()] ?? mod);
        return '';
    });
    return rest ? [...mods, keyName(rest)].join('+') : null;
}

// dbusmenu "shortcut" ([["Control", "n"]]) -> "Ctrl+N". Only the first chord is shown.
export function formatDbusShortcut(shortcut: readonly (readonly string[])[]): string | null {
    const chord = shortcut[0];
    if (!chord?.length)
        return null;
    return chord.map((part, i) =>
        i === chord.length - 1 ? keyName(part) : (MODIFIERS[part.toLowerCase()] ?? part)).join('+');
}
