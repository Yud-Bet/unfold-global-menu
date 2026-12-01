// SPDX-License-Identifier: GPL-2.0-or-later
// Exhaustive check of the real Controller (src/controller.ts) against every order of
// events up to a bound: focus changes, a panel menu's grab, window closes, menu lookups
// finishing (with a menu, an empty menu, nothing, or throwing) in any order, an empty menu
// filling, registrar updates, bus-name updates, and disable. Breadth-first, so each violation prints its shortest path.
//
// The Controller is the real code. The focus tracker is a model of focusTracker() in
// src/extension.ts (which imports gi:// and cannot run under node); keep the two in step.
//
// Usage: node tools/controller-check.ts [--depth N]

import type {BarState, MenuHandle, MenuItem, MenuItemId, MenuSource, SourceName, WindowId, WindowInfo} from '../src/model.ts';
import type {Controller as ControllerType, Focus, FocusTracker} from '../src/controller.ts';

// tools/controller-mutants.ts points this at a broken copy to show the check can fail.
const {Controller} = await import(process.env.CONTROLLER_UNDER_TEST ?? '../src/controller.ts') as
    {Controller: typeof ControllerType};

type Win = 'A' | 'B';
const WINDOWS: readonly Win[] = ['A', 'B'];
// What global.display.focus_window points at: an app window, a non-app window
// (the desktop or the dock), or nothing (on X11, a panel menu's modal grab).
type FocusWindow = Win | 'desktop' | null;
// 'empty': a menu with no items yet, which may fill later (LibreOffice's menu bar).
type Outcome = 'menu' | 'empty' | 'nothing' | 'throws';
const ITEM: MenuItem = {kind: 'action', id: 'quit' as MenuItemId, label: 'Quit', enabled: true, toggle: null, accel: null};
// Sources tried in order, as the last two of extension.ts's three. Two are enough to reach
// resolveFirst's "stop between sources" branch, and its "a later source beats an empty menu"
// one: only gmenu returns an empty menu. dbusmenu, tried first, can only add a source that
// returns nothing or a menu, which the first source here already does.
const SOURCE_NAMES: readonly SourceName[] = ['gmenu', 'actions'];
const OUTCOMES: Record<number, readonly Outcome[]> = {
    0: ['menu', 'empty', 'nothing', 'throws'],
    1: ['menu', 'nothing', 'throws'],
};

type Event =
    | {kind: 'focus'; to: Win | 'desktop'}
    | {kind: 'grab'}
    | {kind: 'close'; win: Win}
    | {kind: 'finish'; key: string; outcome: Outcome}
    | {kind: 'fill'; key: string}
    | {kind: 'registrar'; win: Win}
    | {kind: 'busname'; win: Win}
    | {kind: 'disable'};

const args = process.argv.slice(2);
const DEPTH = args.includes('--depth') ? Number(args[args.indexOf('--depth') + 1]) : Infinity;

interface FakeHandle extends MenuHandle {
    readonly win: Win;
    readonly startedAt: number; // world clock when its lookup started
    readonly createdAt: number;
    destroyed: number;
    filledAt: number | null; // null while it has no items
    readonly listeners: Array<() => void>;
}

interface Pending {
    readonly win: Win;
    readonly source: number;
    readonly generation: number;
    readonly startedAt: number;
    // The empty menu an earlier source of this chain returned, which resolveFirst holds on to.
    readonly carried: FakeHandle | null;
    result: FakeHandle | null;
    readonly settle: (outcome: Outcome) => void;
}

const idOf = (w: Win) => (w === 'A' ? 1 : 2) as WindowId;
const winOf = (id: WindowId): Win => (id === 1 ? 'A' : 'B');

// One run: a fresh Controller and world, driven by a list of events.
class World {
    open = new Set<Win>(WINDOWS);
    focusWindow: FocusWindow;
    // focusTracker(): `shown`, its 'unmanaged' and bus-name handlers, `tracked`, and the
    // two listeners. Handlers on one window run in the order they were connected.
    shown: Win | null = null;
    handlers = new Map<Win, Array<'shown' | 'tracked'>>(WINDOWS.map(w => [w, []]));
    tracked = new Set<Win>();
    listener: (() => void) | null = null;
    closed: ((id: WindowId) => void) | null = null;
    disabled = false;
    // Stands in for Controller.#generation, read off what the Controller renders: it bumps
    // the generation every time it starts showing a window or clears the bar (a 'loading' or
    // 'empty' state, or a menu it already held), and not when a lookup it waits on completes
    // (a 'none' state, or a menu created in this step).
    generation = 0;
    clock = 0;
    lastRegistrar = new Map<Win, number>(WINDOWS.map(w => [w, -1]));
    pending: Pending[] = [];
    handles: FakeHandle[] = [];
    controller: ControllerType;
    // The lookup that settled last: a later source's lookup continues its chain.
    lastSettled: Pending | null = null;
    staleLookups = 0;

    constructor(initialFocus: Win | 'desktop') {
        this.focusWindow = initialFocus;
        const sources: MenuSource[] = SOURCE_NAMES.map((name, index) => ({
            name,
            resolve: (info: WindowInfo) => new Promise<MenuHandle | null>((resolve, reject) => {
                const win = winOf(info.id);
                // The first source starts a chain inside refresh(); each later one continues
                // the chain of the lookup that just returned nothing.
                const generation = index === 0 ? this.generation : this.lastSettled!.generation;
                const prev = index === 0 ? null : this.lastSettled!;
                const carried = prev ? prev.carried ?? (prev.result && prev.result.filledAt === null ? prev.result : null) : null;
                if (generation !== this.generation)
                    this.staleLookups++;
                const p: Pending = {
                    win, source: index, generation, startedAt: this.clock, carried, result: null,
                    settle: outcome => {
                        this.pending.splice(this.pending.indexOf(p), 1);
                        this.lastSettled = p;
                        if (outcome === 'menu' || outcome === 'empty') {
                            p.result = this.#handle(win, name, p.startedAt, outcome === 'menu');
                            resolve(p.result);
                        }
                        else if (outcome === 'nothing')
                            resolve(null);
                        else
                            reject(new Error('lookup failed'));
                    },
                };
                this.pending.push(p);
            }),
        }));
        this.controller = new Controller(sources, this.#tracker(), state => {
            const handle = state.kind === 'menu' ? state.handle as FakeHandle : null;
            if (state.kind === 'loading' || state.kind === 'empty'
                || (handle && handle.createdAt < this.clock && handle.filledAt !== this.clock))
                this.generation++;
        });
    }

    #handle(win: Win, source: SourceName, startedAt: number, filled: boolean): FakeHandle {
        const handle: FakeHandle = {
            win, startedAt, createdAt: this.clock, destroyed: 0, source, filledAt: filled ? this.clock : null, listeners: [],
            items: () => (handle.filledAt === null ? [] : [ITEM]), activate: (_id: MenuItemId) => {}, aboutToShow: () => {}, closed: () => {},
            onChanged: l => { handle.listeners.push(l); },
            destroy: () => { handle.destroyed++; },
        };
        this.handles.push(handle);
        return handle;
    }

    #info(w: Win): WindowInfo {
        return {id: idOf(w), pid: 1, xid: idOf(w), wmClass: null, snap: null, appName: w, gtk: null};
    }

    // show(win) in focusTracker().
    #show(w: Win | null): void {
        if (w === this.shown)
            return;
        if (this.shown)
            this.handlers.set(this.shown, this.handlers.get(this.shown)!.filter(h => h !== 'shown'));
        this.shown = w;
        if (w)
            this.handlers.get(w)!.push('shown');
    }

    #tracker(): FocusTracker {
        return {
            focused: (): Focus => {
                const fw = this.focusWindow;
                if (fw === null && this.shown)
                    return {kind: 'shell'};
                const win = fw === 'desktop' ? null : fw; // appWindow()
                this.#show(win);
                if (!win)
                    return {kind: 'none'};
                if (!this.tracked.has(win)) { // track(win)
                    this.tracked.add(win);
                    this.handlers.get(win)!.push('tracked');
                }
                return {kind: 'app', win: this.#info(win)};
            },
            onChanged: changed => {
                this.listener = changed;
                return () => {
                    this.#show(null);
                    this.listener = null;
                };
            },
            onClosed: listener => {
                this.closed = listener;
                return () => {
                    for (const w of this.tracked)
                        this.handlers.set(w, this.handlers.get(w)!.filter(h => h !== 'tracked'));
                    this.tracked.clear();
                    this.closed = null;
                };
            },
        };
    }

    // The display's notify::focus-window handler in focusTracker().onChanged.
    #notifyFocus(): void {
        if (!this.listener)
            return;
        const fw = this.focusWindow;
        if (this.shown && (fw === null || (fw !== 'desktop' && fw === this.shown)))
            return;
        this.listener();
    }

    // A stale lookup can only end with its result, and the empty menu it carries, destroyed:
    // what it carries changes nothing, so it is not part of its key.
    key(p: Pending): string {
        const current = p.generation === this.generation;
        const carries = !current ? '' : `/${p.carried ? `carries ${this.#describeHandle(p.carried)}` : 'carries none'}`;
        return `${p.win}/${SOURCE_NAMES[p.source]}/${current ? 'current' : 'stale'}/${this.#fresh(p.win, p.startedAt)}${carries}`;
    }

    #carried(h: FakeHandle): boolean {
        return this.pending.some(p => p.carried === h);
    }

    // Held by a lookup the bar still waits on; one only stale lookups hold is as good as destroyed.
    #carriedByCurrent(h: FakeHandle): boolean {
        return this.pending.some(p => p.carried === h && p.generation === this.generation);
    }

    #describeHandle(h: FakeHandle): string {
        return `${h.win}/${this.#fresh(h.win, h.startedAt)}/${h.filledAt === null ? 'empty' : 'filled'}`;
    }

    // A live empty menu, by what tells it apart; filling one of a kind reaches what filling any does.
    fillKey(h: FakeHandle): string {
        return `${this.#describeHandle(h)}/${this.#carried(h) ? 'carried' : 'held'}`;
    }

    #fresh(w: Win, startedAt: number): string {
        // A lookup started in the registrar event's own step runs after the invalidate.
        return startedAt >= this.lastRegistrar.get(w)! ? 'fresh' : 'outdated';
    }

    apply(e: Event | {kind: 'start'}): void {
        this.clock++;
        switch (e.kind) {
        case 'start':
            this.controller.start();
            break;
        case 'focus':
        case 'grab':
            this.focusWindow = e.kind === 'grab' ? null : e.to;
            this.#notifyFocus();
            break;
        case 'close': {
            // Mutter moves focus off a closing window, then emits 'unmanaged'.
            this.open.delete(e.win);
            if (this.focusWindow === e.win) {
                this.focusWindow = null;
                this.#notifyFocus();
            }
            for (const h of [...this.handlers.get(e.win)!]) {
                if (h === 'shown') {
                    this.#show(null);
                    this.listener?.();
                } else {
                    this.handlers.set(e.win, this.handlers.get(e.win)!.filter(x => x !== 'tracked'));
                    this.tracked.delete(e.win);
                    this.closed?.(idOf(e.win));
                }
            }
            break;
        }
        case 'finish':
            this.pending.find(p => this.key(p) === e.key)!.settle(e.outcome);
            break;
        case 'fill': {
            const h = this.handles.find(x => x.destroyed === 0 && x.filledAt === null && this.fillKey(x) === e.key)!;
            h.filledAt = this.clock;
            for (const l of h.listeners)
                l();
            break;
        }
        case 'registrar':
            // registrar.onChanged(xid => controller.invalidate(win => win.xid === xid))
            this.lastRegistrar.set(e.win, this.clock);
            this.controller.invalidate(info => info.xid === idOf(e.win));
            break;
        case 'busname':
            this.listener?.(); // notify::gtk-unique-bus-name on the shown window
            break;
        case 'disable':
            this.disabled = true;
            this.controller.stop();
            break;
        }
    }

    events(): Event[] {
        const out: Event[] = [];
        const seen = new Set<string>();
        for (const p of this.pending) {
            const key = this.key(p);
            if (seen.has(key))
                continue;
            seen.add(key);
            for (const outcome of OUTCOMES[p.source])
                out.push({kind: 'finish', key, outcome});
        }
        const fills = new Set(this.handles.filter(h => h.destroyed === 0 && h.filledAt === null
            && (!this.#carried(h) || this.#carriedByCurrent(h))).map(h => this.fillKey(h)));
        for (const key of fills)
            out.push({kind: 'fill', key});
        if (this.disabled)
            return out;
        for (const w of this.open) {
            if (this.focusWindow !== w)
                out.push({kind: 'focus', to: w});
            out.push({kind: 'close', win: w});
            out.push({kind: 'registrar', win: w});
        }
        if (this.focusWindow !== 'desktop')
            out.push({kind: 'focus', to: 'desktop'});
        if (this.focusWindow !== null)
            out.push({kind: 'grab'});
        if (this.shown)
            out.push({kind: 'busname', win: this.shown});
        out.push({kind: 'disable'});
        return out;
    }

    #describeState(s: BarState): string {
        if (s.kind === 'empty')
            return 'empty';
        const h = s.kind === 'menu' ? s.handle as FakeHandle : null;
        return `${s.kind}:${winOf(s.win.id)}${h ? `:${this.#describeHandle(h)}/${h.destroyed}` : ''}`;
    }

    // Everything that decides what the run can do next.
    fingerprint(): string {
        // Merged stale lookups each carry an empty menu of the same kind: count kinds there too.
        const live = this.handles.filter(h => h.destroyed === 0);
        const held = live.filter(h => !this.#carried(h)).map(h => this.fillKey(h)).sort();
        const carried = [...new Set(live.filter(h => this.#carriedByCurrent(h)).map(h => this.fillKey(h)))].sort();
        return JSON.stringify([
            [...this.open].sort(), this.focusWindow, this.shown, [...this.handlers], [...this.tracked].sort(),
            this.listener !== null, this.closed !== null, this.disabled,
            this.#describeState(this.controller.state),
            // A stale lookup can only end in its own result being destroyed, so two stale
            // lookups of one kind reach nothing one cannot: count kinds, not lookups.
            [...new Set(this.pending.map(p => this.key(p)))].sort(), held, carried,
        ]);
    }

    // The properties. Each returns null when it holds, or what went wrong.
    violations(): Array<[string, string]> {
        const s = this.controller.state;
        const out: Array<[string, string]> = [];
        const shownWin = s.kind === 'empty' ? null : winOf(s.win.id);
        if (!this.disabled && shownWin !== this.shown)
            out.push(['P1 bar follows focus', `the bar shows ${this.#describeState(s)} while the focused app window is ${this.shown ?? 'none'}`]);
        if (shownWin && !this.open.has(shownWin))
            out.push(['P2 no closed window', `the bar shows ${this.#describeState(s)} after ${shownWin} closed`]);
        if (s.kind === 'menu' && (s.handle as FakeHandle).destroyed > 0)
            out.push(['P3 shown menu is live', `the bar shows a menu of ${shownWin} that was already destroyed`]);
        if (s.kind === 'menu' && (s.handle as FakeHandle).win !== shownWin)
            out.push(['P1 bar follows focus', `the bar shows ${(s.handle as FakeHandle).win}'s menu under ${shownWin}`]);
        for (const h of this.handles) {
            if (h.destroyed > 1)
                out.push(['P4 destroyed once', `a menu of ${h.win} was destroyed ${h.destroyed} times`]);
        }
        for (const w of WINDOWS) {
            // An empty menu a running lookup chain holds is destroyed when that chain ends.
            const live = this.handles.filter(h => h.win === w && h.destroyed === 0 && !this.#carried(h));
            if (!this.open.has(w) && live.length > 0)
                out.push(['P5 no leak', `${w} closed but ${live.length} of its menus were never destroyed`]);
            else if (this.disabled && live.length > 0)
                out.push(['P5 no leak', `after disable, ${live.length} menus of ${w} were never destroyed`]);
            else if (live.length > 1)
                out.push(['P5 no leak', `${w} holds ${live.length} live menus; the cache keeps one`]);
        }
        if (s.kind === 'menu' && this.#fresh(shownWin!, (s.handle as FakeHandle).startedAt) === 'outdated')
            out.push(['P6 registrar update shows', `the bar shows a menu of ${shownWin} looked up before its registrar update`]);
        if (s.kind === 'none' && this.handles.some(h => h.win === shownWin && h.destroyed === 0 && h.filledAt !== null
            && !this.#carried(h) && this.#fresh(h.win, h.startedAt) === 'fresh'))
            out.push(['P9 filled menu shows', `the bar shows no menu for ${shownWin} while its menu has filled`]);
        if (this.staleLookups > 0)
            out.push(['P8 no wasted lookups', `a lookup started for a window the bar had already moved away from`]);
        if (s.kind === 'loading' && !this.pending.some(p => p.win === shownWin && p.generation === this.generation))
            out.push(['P7 loading ends', `the bar says loading ${shownWin} but no lookup for it is running`]);
        return out;
    }
}

const describeEvent = (e: Event | {kind: 'init'; focus: string}): string => {
    switch (e.kind) {
    case 'init': return `enable the extension while focus is on ${e.focus}`;
    case 'focus': return e.to === 'desktop' ? 'focus the desktop' : `focus window ${e.to}`;
    case 'grab': return 'a panel menu grabs focus (focus_window becomes null)';
    case 'close': return `close window ${e.win}`;
    case 'finish': {
        const [win, source, gen, fresh] = e.key.split('/');
        const result = {menu: 'returns a menu', empty: 'returns an empty menu', nothing: 'returns nothing', throws: 'throws'}[e.outcome];
        return `the ${source} lookup for ${win} (${gen}${fresh === 'outdated' ? ', started before the last registrar update' : ''}) ${result}`;
    }
    case 'fill': {
        const [win, fresh, , where] = e.key.split('/');
        return `${win}'s empty menu${fresh === 'outdated' ? ' (looked up before the last registrar update)' : ''}${where === 'carried' ? ', held by a running lookup,' : ''} fills`;
    }
    case 'registrar': return `the registrar reports a new menu for ${e.win} (controller.invalidate)`;
    case 'busname': return `${e.win} sets _GTK_UNIQUE_BUS_NAME (bus-name notify)`;
    case 'disable': return 'disable the extension (controller.stop)';
    }
};

// resolveFirst logs each throwing lookup; the explorer makes thousands of them.
console.error = () => {};

const settle = () => new Promise(r => setImmediate(r));

async function replay(init: Win | 'desktop', path: readonly Event[]): Promise<World> {
    const world = new World(init);
    world.apply({kind: 'start'});
    await settle();
    for (const e of path) {
        world.apply(e);
        await settle();
    }
    return world;
}

const seen = new Set<string>();
const found = new Map<string, {detail: string; init: Win | 'desktop'; path: Event[]}>();
let frontier: Array<{init: Win | 'desktop'; path: Event[]}> = [{init: 'desktop', path: []}, {init: 'A', path: []}];
let depth = 0;
let states = 0;
let cut = false; // some state at the depth bound still had events
const t0 = Date.now();
while (frontier.length > 0 && depth <= DEPTH) {
    const next: typeof frontier = [];
    for (const node of frontier) {
        const world = await replay(node.init, node.path);
        const fp = world.fingerprint();
        if (seen.has(fp))
            continue;
        seen.add(fp);
        states++;
        const bad = world.violations();
        for (const [name, detail] of bad) {
            if (!found.has(name))
                found.set(name, {detail, ...node});
        }
        if (bad.length > 0)
            continue;
        if (depth === DEPTH) {
            cut ||= world.events().length > 0;
            continue;
        }
        for (const e of world.events())
            next.push({init: node.init, path: [...node.path, e]});
    }
    frontier = next;
    depth++;
}
const exhausted = !cut;

console.log(`controller-check: ${states} distinct states, ${exhausted ? 'every reachable state' : `paths up to ${DEPTH} events`}, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
for (const [name, {detail, init, path}] of found) {
    console.log(`\nVIOLATED ${name}: ${detail}`);
    [{kind: 'init' as const, focus: init === 'A' ? 'window A' : 'the desktop'}, ...path]
        .forEach((e, i) => console.log(`  ${i + 1}. ${describeEvent(e)}`));
}
if (found.size === 0)
    console.log('All properties hold.');
process.exit(found.size === 0 ? 0 : 1);
