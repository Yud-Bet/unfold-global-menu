import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {BarState, MenuHandle, MenuSource, SourceName, WindowInfo} from '../src/model.ts';
import {Controller, type Focus, resolveFirst} from '../src/controller.ts';

const win = (appName: string): WindowInfo => ({pid: 1, xid: null, wmClass: null, appName, gtk: null});
const app = (appName: string): Focus => ({kind: 'app', win: win(appName)});

function fakeHandle(source: SourceName, log: string[]): MenuHandle {
    return {
        source, items: () => [], activate: () => {}, aboutToShow: () => {}, onChanged: () => {},
        destroy: () => log.push(`destroy ${source}`),
    };
}

function source(name: SourceName, result: (w: WindowInfo) => Promise<MenuHandle | null>): MenuSource {
    return {name, resolve: result};
}

test('resolveFirst returns the first non-null source and skips throwing ones', async () => {
    const log: string[] = [];
    const sources = [
        source('dbusmenu', async () => null),
        source('gmenu', async () => { throw new Error('boom'); }),
        source('actions', async () => fakeHandle('actions', log)),
    ];
    const handle = await resolveFirst(sources, win('A'), () => true);
    assert.equal(handle?.source, 'actions');
});

test('a result for a stale generation is destroyed, not rendered', async () => {
    const log: string[] = [];
    const pending: Array<(h: MenuHandle) => void> = [];
    const slow = source('gmenu', () => new Promise(resolve => pending.push(resolve)));
    let focused: Focus = app('First');
    let onFocus = () => {};
    const states: BarState[] = [];
    const controller = new Controller([slow], {focused: () => focused, onChanged: l => { onFocus = l; return () => {}; }},
        s => states.push(s));

    controller.start();
    focused = app('Second');
    onFocus();
    pending[0](fakeHandle('gmenu', log)); // First's menu arrives late
    pending[1](fakeHandle('dbusmenu', log));
    await new Promise(r => setTimeout(r, 0));

    assert.deepEqual(log, ['destroy gmenu']);
    assert.deepEqual(states.map(s => s.kind === 'empty' ? 'empty' : `${s.kind} ${s.win.appName}`),
        ['loading First', 'loading Second', 'menu Second']);

    focused = {kind: 'none'};
    onFocus();
    assert.deepEqual(log, ['destroy gmenu', 'destroy dbusmenu']);
    assert.equal(controller.state.kind, 'empty');
});

test('a window with no menu gets the none state', async () => {
    const controller = new Controller([source('gmenu', async () => null)],
        {focused: () => app('Calc'), onChanged: () => () => {}}, () => {});
    controller.start();
    await new Promise(r => setTimeout(r, 0));
    const state = controller.state;
    assert.equal(state.kind, 'none');
});

test('shell focus keeps the menu and its handle; none clears it; an app switch re-resolves', async () => {
    const log: string[] = [];
    let focused: Focus = app('Editor');
    let onFocus = () => {};
    const states: string[] = [];
    const controller = new Controller([source('gmenu', async w => fakeHandle(w.appName === 'Editor' ? 'gmenu' : 'actions', log))],
        {focused: () => focused, onChanged: l => { onFocus = l; return () => {}; }},
        s => states.push(s.kind === 'empty' ? 'empty' : `${s.kind} ${s.win.appName}`));
    const settle = () => new Promise(r => setTimeout(r, 0));

    controller.start();
    await settle();
    const menu = controller.state;

    focused = {kind: 'shell'};
    onFocus();
    await settle();
    assert.equal(controller.state, menu);
    assert.deepEqual(log, []);

    focused = app('Terminal');
    onFocus();
    await settle();
    assert.deepEqual(log, ['destroy gmenu']);

    focused = {kind: 'none'};
    onFocus();
    assert.deepEqual(log, ['destroy gmenu', 'destroy actions']);
    assert.deepEqual(states, ['loading Editor', 'menu Editor', 'loading Terminal', 'menu Terminal', 'empty']);
});
