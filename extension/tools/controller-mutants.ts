// SPDX-License-Identifier: GPL-2.0-or-later
// Shows that tools/controller-check.ts can fail: each mutant breaks one guard in a copy of
// src/controller.ts, and the check must report the named property on that copy.
// A mutant whose text no longer appears in src/controller.ts fails too: update it.
//
// Usage: node tools/controller-mutants.ts

import {execFile} from 'node:child_process';
import {copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

const run = promisify(execFile);

const MUTANTS: ReadonlyArray<{name: string; find: string; replace: string; expect: string}> = [
    {
        name: 'a late lookup is shown even after focus moved on',
        find: `            if (!isCurrent()) {
                handle?.destroy();
                return;
            }
            if (!handle) {`,
        replace: `            if (!handle) {`,
        expect: 'P1 bar follows focus',
    },
    {
        name: 'resolveFirst keeps trying sources after focus moved on',
        find: `        if (!isCurrent()) {
            handle?.destroy();
            empty?.destroy();
            return null;
        }
`,
        replace: ``,
        expect: 'P8 no wasted lookups',
    },
    {
        name: 'shell focus clears the bar like no focus',
        find: `        if (focus.kind !== 'shell')
            this.#show(focus);`,
        replace: `        this.#show(focus.kind === 'shell' ? {kind: 'none'} : focus);`,
        expect: 'P1 bar follows focus',
    },
    {
        name: 'evicting a window forgets its menu without destroying it',
        find: `        this.#menus.get(id)?.handle.destroy();
        this.#menus.delete(id);`,
        replace: `        this.#menus.delete(id);`,
        expect: 'P5 no leak',
    },
    {
        name: 'evicting a window destroys its menu but keeps it cached',
        find: `        this.#menus.get(id)?.handle.destroy();
        this.#menus.delete(id);`,
        replace: `        this.#menus.get(id)?.handle.destroy();`,
        expect: 'P4 destroyed once',
    },
    {
        name: 'invalidate drops the shown menu without resolving again',
        find: `        const focus = this.#focus.focused();
        this.#show(focus.kind === 'shell' ? {kind: 'app', win: this.#state.win} : focus);`,
        replace: ``,
        expect: 'P3 shown menu is live',
    },
    {
        name: 'a registrar update during a panel-menu grab leaves the bar as is (finding F1)',
        find: `        const focus = this.#focus.focused();
        this.#show(focus.kind === 'shell' ? {kind: 'app', win: this.#state.win} : focus);`,
        replace: `        this.refresh();`,
        expect: 'P3 shown menu is live',
    },
    {
        name: 'a window with no menu stays loading',
        find: `            if (!handle) {
                this.#set({kind: 'none', win});
                return;
            }`,
        replace: `            if (!handle)
                return;`,
        expect: 'P7 loading ends',
    },
    {
        name: 'refocusing a window resolves again instead of using its cached menu',
        find: `        const cached = this.#menus.get(win.id);`,
        replace: `        const cached = undefined as {handle: MenuHandle} | undefined;`,
        expect: 'P5 no leak',
    },
    {
        name: 'disable keeps cached menus alive',
        find: `        for (const id of [...this.#menus.keys()])
            this.#evict(id);
        this.#set({kind: 'empty'});`,
        replace: `        this.#set({kind: 'empty'});`,
        expect: 'P5 no leak',
    },
    {
        name: 'a registrar update keeps the menu that a lookup started before it found',
        find: `        if (this.#state.kind === 'empty' || !match(this.#state.win))
            return;`,
        replace: `        if (this.#state.kind !== 'menu' || !match(this.#state.win))
            return;`,
        expect: 'P6 registrar update shows',
    },
    {
        name: 'an empty menu that fills is never shown',
        find: `                if (this.#empty === handle && handle.items().length > 0) {`,
        replace: `                if (false) {`,
        expect: 'P9 filled menu shows',
    },
    {
        name: 'an empty menu is kept when the bar moves to another window',
        find: `        const generation = ++this.#generation;
        this.#dropEmpty();`,
        replace: `        const generation = ++this.#generation;`,
        expect: 'P5 no leak',
    },
    {
        name: 'resolveFirst keeps the empty menu it held once a later source has one',
        find: `        if (handle && handle.items().length > 0) {
            empty?.destroy();`,
        replace: `        if (handle && handle.items().length > 0) {`,
        expect: 'P5 no leak',
    },
];

const here = new URL('.', import.meta.url).pathname;
const original = readFileSync(join(here, '../src/controller.ts'), 'utf8');
const results = await Promise.all(MUTANTS.map(async mutant => {
    if (!original.includes(mutant.find))
        return {mutant, ok: false, why: 'its text is no longer in src/controller.ts'};
    const dir = mkdtempSync(join(tmpdir(), 'controller-mutant-'));
    try {
        copyFileSync(join(here, '../src/model.ts'), join(dir, 'model.ts'));
        writeFileSync(join(dir, 'controller.ts'), original.replace(mutant.find, mutant.replace));
        const out = await run(process.execPath, [join(here, 'controller-check.ts')],
            {env: {...process.env, CONTROLLER_UNDER_TEST: join(dir, 'controller.ts')}, maxBuffer: 1 << 24})
            .then(r => r.stdout, (e: {stdout?: string; stderr?: string}) => `${e.stdout ?? ''}${e.stderr ?? ''}`);
        return out.includes(`VIOLATED ${mutant.expect}:`)
            ? {mutant, ok: true, why: ''}
            : {mutant, ok: false, why: `the check did not report ${mutant.expect}:\n${out}`};
    } finally {
        rmSync(dir, {recursive: true, force: true});
    }
}));
for (const {mutant, ok, why} of results)
    console.log(`${ok ? 'caught' : 'MISSED'}  ${mutant.expect.padEnd(28)} ${mutant.name}${ok ? '' : `\n  ${why}`}`);
process.exit(results.every(r => r.ok) ? 0 : 1);
