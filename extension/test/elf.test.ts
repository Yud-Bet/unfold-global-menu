// SPDX-License-Identifier: GPL-2.0-or-later
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {gresourceSections, type ReadAt} from '../src/elf.ts';

interface Spec {
    name: string;
    type?: number;
    data?: string;
    // Override the stored size, e.g. to point past the end of the file.
    size?: number;
}

const PROGBITS = 1;
const NOBITS = 8;

// Lays out an ELF file: header, section data, the name table, then the section header table.
function elf(sections: Spec[], {is64 = true, le = true, extended = false, version = 1} = {}): Uint8Array {
    const ehsize = is64 ? 64 : 52;
    const shentsize = is64 ? 64 : 40;
    const all: Spec[] = [{name: ''}, ...sections, {name: '.shstrtab', type: 3}];
    const enc = new TextEncoder();
    let names = '\0';
    const nameAt = all.map(s => {
        if (!s.name)
            return 0;
        const at = names.length;
        names += `${s.name}\0`;
        return at;
    });
    const bodies = all.map((s, i) => (i === all.length - 1 ? enc.encode(names) : enc.encode(s.data ?? '')));
    const offsets: number[] = [];
    let at = ehsize;
    for (const body of bodies) {
        offsets.push(at);
        at += body.length;
    }
    const shoff = at;
    const out = new Uint8Array(shoff + shentsize * all.length);
    const v = new DataView(out.buffer);
    const word = (pos: number, value: number) => (is64 ? v.setBigUint64(pos, BigInt(value), le) : v.setUint32(pos, value, le));
    out.set([0x7f, 0x45, 0x4c, 0x46, is64 ? 2 : 1, le ? 1 : 2, version]);
    word(is64 ? 0x28 : 0x20, shoff);
    v.setUint16(is64 ? 0x3a : 0x2e, shentsize, le);
    v.setUint16(is64 ? 0x3c : 0x30, extended ? 0 : all.length, le);
    v.setUint16(is64 ? 0x3e : 0x32, extended ? 0xffff : all.length - 1, le);
    all.forEach((s, i) => {
        out.set(bodies[i], offsets[i]);
        const h = shoff + i * shentsize;
        v.setUint32(h, nameAt[i], le);
        v.setUint32(h + 4, s.type ?? (i === 0 ? 0 : PROGBITS), le);
        word(h + (is64 ? 0x18 : 0x10), offsets[i]);
        word(h + (is64 ? 0x20 : 0x14), s.size ?? bodies[i].length);
        if (i === 0 && extended) {
            word(h + (is64 ? 0x20 : 0x14), all.length);
            v.setUint32(h + (is64 ? 0x28 : 0x18), all.length - 1, le);
        }
    });
    return out;
}

const readerOf = (file: Uint8Array): ReadAt => async (offset, length) => {
    if (offset + length > file.length)
        throw new Error('past end of file');
    return file.subarray(offset, offset + length);
};

const sections = async (file: Uint8Array) =>
    (await gresourceSections(readerOf(file)))?.map(bytes => new TextDecoder().decode(bytes)) ?? null;

test('returns the .gresource.* sections in file order', async () => {
    const file = elf([{name: '.text', data: 'code'}, {name: '.gresource.app', data: 'first'}, {name: '.gresource.lib', data: 'second'}]);
    assert.deepEqual(await sections(file), ['first', 'second']);
});

test('reads every class and byte order', async () => {
    for (const is64 of [true, false]) {
        for (const le of [true, false])
            assert.deepEqual(await sections(elf([{name: '.gresource.x', data: 'res'}], {is64, le})), ['res'], `is64=${is64} le=${le}`);
    }
});

test('follows extended section numbering through section 0', async () => {
    assert.deepEqual(await sections(elf([{name: '.gresource.x', data: 'res'}], {extended: true})), ['res']);
});

test('skips sections that are not SHT_PROGBITS', async () => {
    assert.deepEqual(await sections(elf([{name: '.gresource.bss', type: NOBITS, data: 'zero'}, {name: '.gresource.x', data: 'res'}])), ['res']);
});

test('needs the full ".gresource." prefix', async () => {
    const file = elf([{name: '.gresource', data: 'a'}, {name: '.gresourcex', data: 'b'}, {name: 'x.gresource.y', data: 'c'}, {name: '.gresource.', data: 'd'}]);
    assert.deepEqual(await sections(file), ['d']);
});

test('an ELF without resource sections has none, not a fallback', async () => {
    assert.deepEqual(await sections(elf([{name: '.text', data: 'code'}])), []);
});

test('skips a section that runs past the end and keeps the rest', async () => {
    assert.deepEqual(await sections(elf([{name: '.gresource.bad', data: 'x', size: 1 << 20}, {name: '.gresource.ok', data: 'res'}])), ['res']);
});

test('a truncated section table yields nothing', async () => {
    const file = elf([{name: '.gresource.x', data: 'res'}]);
    assert.deepEqual(await sections(file.subarray(0, file.length - 10)), []);
});

test('files libelf does not call ELF take the standalone path', async () => {
    assert.equal(await sections(new TextEncoder().encode('GVariant'.padEnd(80, '\0'))), null);
    assert.equal(await sections(new Uint8Array(10)), null);
    assert.equal(await sections(elf([{name: '.gresource.x', data: 'res'}], {version: 0})), null);
    const badClass = elf([{name: '.gresource.x', data: 'res'}]);
    badClass[4] = 3;
    assert.equal(await sections(badClass), null);
});
