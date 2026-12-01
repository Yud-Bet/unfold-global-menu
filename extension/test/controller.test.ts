// SPDX-License-Identifier: GPL-2.0-or-later
import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {BarState, MenuHandle, MenuItem, MenuItemId, MenuSource, SourceName, WindowId, WindowInfo} from '../src/model.ts';
import {Controller, type Focus, type FocusTracker, resolveFirst} from '../src/controller.ts';

const idOf = (appName: string) => [...appName].reduce((n, c) => n * 31 + c.charCodeAt(0), 0) as WindowId;
const win = (appName: string, xid: number | null = null): WindowInfo =>
    ({id: idOf(appName), pid: 1, xid, wmClass: null, snap: null, appName, gtk: null});
const app = (appName: string, xid: number | null = null): Focus => ({kind: 'app', win: win(appName, xid)});
const describe = (s: BarState) => s.kind === 'empty' ? 'empty' : `${s.kind} ${s.win.appName}`;
const settle = () => new Promise(r => setTimeout(r, 0));

function fakeFocus(initial: Focus) {
    let focused = initial;
    let changed = () => {};
    let closed = (_id: WindowId) => {};
    const tracker: FocusTracker = {
        focused: () => focused,
        onChanged: l => { changed = l; return () => {}; },
        onClosed: l => { closed = l; return () => {}; },
    };
    return {
        tracker,
        focus(next: Focus) {
            focused = next;
            changed();
        },
        close: (appName: string) => closed(idOf(appName)),
    };
}

const ITEM: MenuItem = {kind: 'action', id: 'quit' as MenuItemId, label: 'Quit', enabled: true, toggle: null, accel: null};

// A handle with one item, or none when `empty`; `fill` gives an empty one its item.
function fakeHandle(source: SourceName, log: string[], name: string = source, empty = false):
    MenuHandle & {change: () => void; fill: () => void} {
    const listeners: Array<() => void> = [];
    let items: MenuItem[] = empty ? [] : [ITEM];
    const change = () => listeners.forEach(l => l());
    return {
        source, items: () => items, activate: () => {}, aboutToShow: () => {}, closed: () => {}, onChanged: l => listeners.push(l),
        destroy: () => log.push(`destroy ${name}`),
        change,
        fill: () => {
            items = [ITEM];
            change();
        },
    };
}

// Resolves every window to a handle named after it, logging resolves and destroys.
function namedSource(log: string[], handles = new Map<string, ReturnType<typeof fakeHandle>>()): MenuSource {
    return source('gmenu', async w => {
        log.push(`resolve ${w.appName}`);
        const handle = fakeHandle('gmenu', log, w.appName);
        handles.set(w.appName, handle);
        return handle;
    });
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
    const focus = fakeFocus(app('First'));
    const states: BarState[] = [];
    const controller = new Controller([slow], focus.tracker, s => states.push(s));

    controller.start();
    focus.focus(app('Second'));
    pending[0](fakeHandle('gmenu', log)); // First's menu arrives late
    pending[1](fakeHandle('dbusmenu', log));
    await settle();

    assert.deepEqual(log, ['destroy gmenu']);
    assert.deepEqual(states.map(describe), ['loading First', 'loading Second', 'menu Second']);

    focus.focus({kind: 'none'});
    assert.equal(controller.state.kind, 'empty');
});

test('a window with no menu gets the none state', async () => {
    let resolves = 0;
    const focus = fakeFocus(app('Calc'));
    const controller = new Controller([source('gmenu', async () => { resolves++; return null; })],
        focus.tracker, () => {});
    controller.start();
    await settle();
    assert.equal(controller.state.kind, 'none');

    focus.focus(app('Other'));
    focus.focus(app('Calc'));
    await settle();
    assert.equal(controller.state.kind, 'none');
    assert.equal(resolves, 3);
});

test('shell focus keeps the menu; none clears the bar but keeps cached handles', async () => {
    const log: string[] = [];
    const focus = fakeFocus(app('Editor'));
    const states: string[] = [];
    const controller = new Controller([namedSource(log)], focus.tracker, s => states.push(describe(s)));

    controller.start();
    await settle();
    const menu = controller.state;

    focus.focus({kind: 'shell'});
    await settle();
    assert.equal(controller.state, menu);

    focus.focus(app('Terminal'));
    await settle();
    focus.focus({kind: 'none'});
    assert.deepEqual(log, ['resolve Editor', 'resolve Terminal']);
    assert.deepEqual(states, ['loading Editor', 'menu Editor', 'loading Terminal', 'menu Terminal', 'empty']);
});

test('refocusing a window shows its cached menu at once, without resolving again', async () => {
    const log: string[] = [];
    const focus = fakeFocus(app('A'));
    const states: string[] = [];
    const controller = new Controller([namedSource(log)], focus.tracker, s => states.push(describe(s)));

    controller.start();
    await settle();
    focus.focus(app('B'));
    await settle();
    focus.focus(app('A'));
    assert.deepEqual(states, ['loading A', 'menu A', 'loading B', 'menu B', 'menu A']);
    assert.deepEqual(log, ['resolve A', 'resolve B']);
});

test('closing a window destroys its menu; reopening it resolves again', async () => {
    const log: string[] = [];
    const focus = fakeFocus(app('A'));
    const controller = new Controller([namedSource(log)], focus.tracker, () => {});

    controller.start();
    await settle();
    focus.focus(app('B'));
    await settle();
    focus.close('A');
    assert.deepEqual(log, ['resolve A', 'resolve B', 'destroy A']);

    focus.focus(app('A'));
    await settle();
    assert.deepEqual(log, ['resolve A', 'resolve B', 'destroy A', 'resolve A']);
    assert.equal(describe(controller.state), 'menu A');
});

test('invalidate re-resolves the shown window and only evicts a background one', async () => {
    const log: string[] = [];
    const focus = fakeFocus(app('A', 1));
    const states: string[] = [];
    const controller = new Controller([namedSource(log)], focus.tracker, s => states.push(describe(s)));

    controller.start();
    await settle();
    focus.focus(app('B', 2));
    await settle();
    states.length = 0;
    log.length = 0;

    controller.invalidate(w => w.xid === 2);
    await settle();
    assert.deepEqual(log, ['destroy B', 'resolve B']);
    assert.deepEqual(states, ['loading B', 'menu B']);

    controller.invalidate(w => w.xid === 1);
    assert.deepEqual(log, ['destroy B', 'resolve B', 'destroy A']);
    assert.deepEqual(states, ['loading B', 'menu B']);

    focus.focus(app('A', 1));
    await settle();
    assert.deepEqual(log, ['destroy B', 'resolve B', 'destroy A', 'resolve A']);
});

test('invalidate re-resolves the shown window while a panel menu holds focus', async () => {
    const log: string[] = [];
    const focus = fakeFocus(app('A', 1));
    const states: string[] = [];
    const controller = new Controller([namedSource(log)], focus.tracker, s => states.push(describe(s)));

    controller.start();
    await settle();
    focus.focus({kind: 'shell'});
    states.length = 0;
    log.length = 0;

    controller.invalidate(w => w.xid === 1);
    await settle();
    assert.deepEqual(log, ['destroy A', 'resolve A']);
    assert.deepEqual(states, ['loading A', 'menu A']);
});

test('a menu change renders only while that menu is shown', async () => {
    const log: string[] = [];
    const handles = new Map<string, ReturnType<typeof fakeHandle>>();
    const focus = fakeFocus(app('A'));
    const states: string[] = [];
    const controller = new Controller([namedSource(log, handles)], focus.tracker, s => states.push(describe(s)));

    controller.start();
    await settle();
    focus.focus(app('B'));
    await settle();
    focus.focus(app('A'));
    focus.focus(app('B'));
    states.length = 0;

    handles.get('A')!.change();
    assert.deepEqual(states, []);
    handles.get('B')!.change();
    assert.deepEqual(states, ['menu B']);
});

test('stop destroys every cached menu', async () => {
    const log: string[] = [];
    const focus = fakeFocus(app('A'));
    const controller = new Controller([namedSource(log)], focus.tracker, () => {});

    controller.start();
    await settle();
    focus.focus(app('B'));
    await settle();
    controller.stop();
    assert.deepEqual(log.filter(l => l.startsWith('destroy')).sort(), ['destroy A', 'destroy B']);
    assert.equal(controller.state.kind, 'empty');
});

test('resolveFirst prefers a later handle with items over an empty one, and falls back to it', async () => {
    const log: string[] = [];
    const picked = await resolveFirst([
        source('gmenu', async () => fakeHandle('gmenu', log, 'empty', true)),
        source('actions', async () => fakeHandle('actions', log)),
    ], win('A'), () => true);
    assert.equal(picked?.source, 'actions');
    assert.deepEqual(log, ['destroy empty']);

    const fallback = await resolveFirst([
        source('gmenu', async () => fakeHandle('gmenu', log, 'first', true)),
        source('actions', async () => fakeHandle('actions', log, 'second', true)),
    ], win('A'), () => true);
    assert.equal(fallback?.source, 'gmenu');
    assert.deepEqual(log, ['destroy empty', 'destroy second']);
});

test('an empty menu shows none, then the menu once it fills', async () => {
    const log: string[] = [];
    const handle = fakeHandle('gmenu', log, 'A', true);
    const focus = fakeFocus(app('A'));
    const states: string[] = [];
    const controller = new Controller([source('gmenu', async () => handle)], focus.tracker, s => states.push(describe(s)));

    controller.start();
    await settle();
    assert.deepEqual(states, ['loading A', 'none A']);
    handle.fill();
    assert.deepEqual(states, ['loading A', 'none A', 'menu A']);

    // Filled, it is cached like any other menu.
    focus.focus(app('B'));
    await settle();
    focus.focus(app('A'));
    assert.equal(describe(controller.state), 'menu A');
    assert.deepEqual(log, []);
});

test('an empty menu is dropped when focus moves on, and its late fill changes nothing', async () => {
    const log: string[] = [];
    const handles: Array<ReturnType<typeof fakeHandle>> = [];
    const focus = fakeFocus(app('A'));
    const states: string[] = [];
    const controller = new Controller([source('gmenu', async w => {
        const handle = fakeHandle('gmenu', log, w.appName, w.appName === 'A');
        handles.push(handle);
        return handle;
    })], focus.tracker, s => states.push(describe(s)));

    controller.start();
    await settle();
    focus.focus(app('B'));
    assert.deepEqual(log, ['destroy A']);
    await settle();
    handles[0].fill();
    assert.deepEqual(states, ['loading A', 'none A', 'loading B', 'menu B']);

    focus.focus(app('A'));
    await settle();
    assert.equal(handles.length, 3); // resolved again: an empty menu is not cached

    controller.stop();
    assert.deepEqual(log.sort(), ['destroy A', 'destroy A', 'destroy B']);
});
