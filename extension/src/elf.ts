// SPDX-License-Identifier: GPL-2.0-or-later
// Finds the GResource bundles an ELF file carries, the way `gresource` (gio/gresource-tool.c)
// does with libelf: SHT_PROGBITS sections named ".gresource.*". Pure module.

// Reads exactly `length` bytes at `offset`; rejects past the end of the file.
export type ReadAt = (offset: number, length: number) => Promise<Uint8Array>;

const SHT_PROGBITS = 1;
const SHN_XINDEX = 0xffff;
const PREFIX = '.gresource.';

interface Section {
    readonly name: number;
    readonly type: number;
    readonly link: number;
    readonly offset: number;
    readonly size: number;
}

// The raw bytes of each resource section, or null when the file is not ELF as libelf sees it
// (gresource then loads the whole file as a standalone bundle).
export async function gresourceSections(readAt: ReadAt): Promise<Uint8Array[] | null> {
    let ident: Uint8Array;
    try {
        ident = await readAt(0, 64);
    } catch {
        // Shorter than an ELF64 header; an ELF32 one is 52 bytes, but nothing real is that small.
        return null;
    }
    // libelf's ELF_K_ELF: magic, a known class and byte order, and EV_CURRENT.
    const [m0, m1, m2, m3, cls, data, version] = ident;
    if (m0 !== 0x7f || m1 !== 0x45 || m2 !== 0x4c || m3 !== 0x46 || (cls !== 1 && cls !== 2) || (data !== 1 && data !== 2) || version !== 1)
        return null;
    const is64 = cls === 2;
    const le = data === 1;
    const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const word = (v: DataView, at: number) => (is64 ? Number(v.getBigUint64(at, le)) : v.getUint32(at, le));
    const head = view(ident);
    const shoff = word(head, is64 ? 0x28 : 0x20);
    const shentsize = head.getUint16(is64 ? 0x3a : 0x2e, le);
    let shnum = head.getUint16(is64 ? 0x3c : 0x30, le);
    let shstrndx = head.getUint16(is64 ? 0x3e : 0x32, le);
    if (shoff === 0 || shentsize < (is64 ? 64 : 40))
        return [];

    const section = async (index: number): Promise<Section> => {
        const v = view(await readAt(shoff + index * shentsize, shentsize));
        return {
            name: v.getUint32(0, le),
            type: v.getUint32(4, le),
            link: v.getUint32(is64 ? 0x28 : 0x18, le),
            offset: word(v, is64 ? 0x18 : 0x10),
            size: word(v, is64 ? 0x20 : 0x14),
        };
    };

    try {
        // Extended numbering (elf_getshdrnum / elf_getshdrstrndx): section 0 holds the real values.
        if (shnum === 0 || shstrndx === SHN_XINDEX) {
            const zero = await section(0);
            if (shnum === 0)
                shnum = zero.size;
            if (shstrndx === SHN_XINDEX)
                shstrndx = zero.link;
        }
        const strtab = await section(shstrndx);
        const names = await readAt(strtab.offset, strtab.size);
        const table = view(await readAt(shoff, shentsize * shnum));
        const found: Uint8Array[] = [];
        for (let i = 1; i < shnum; i++) {
            const at = i * shentsize;
            if (table.getUint32(at + 4, le) !== SHT_PROGBITS)
                continue;
            const nameAt = table.getUint32(at, le);
            if (nameAt >= names.length || !hasPrefix(names, nameAt))
                continue;
            try {
                found.push(await readAt(word(table, at + (is64 ? 0x18 : 0x10)), word(table, at + (is64 ? 0x20 : 0x14))));
            } catch {
                // A section that runs past the end of the file: skip it, keep the others.
            }
        }
        return found;
    } catch {
        // Section headers or their names past the end of the file: a damaged ELF has no resources.
        return [];
    }
}

// elf_strptr gives a NUL-terminated name; ".gresource." must start it.
function hasPrefix(names: Uint8Array, at: number): boolean {
    for (let i = 0; i < PREFIX.length; i++) {
        if (names[at + i] !== PREFIX.charCodeAt(i))
            return false;
    }
    return true;
}
