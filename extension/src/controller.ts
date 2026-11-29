// The one owner of BarState. Pure module: focus tracking and rendering are injected.

import type {BarState, MenuHandle, MenuSource, WindowId, WindowInfo} from './model.ts';

export type Focus =
    | { readonly kind: 'app'; readonly win: WindowInfo }
    | { readonly kind: 'none' } // nothing, or a non-app window (desktop, dock), has focus
    | { readonly kind: 'shell' }; // the shell holds focus (a menu's grab); the shown app is still open

export interface FocusTracker {
    readonly focused: () => Focus;
    // Returns a function that disconnects the listener.
    readonly onChanged: (listener: () => void) => () => void;
    // Fires when an app window that `focused` returned closes.
    readonly onClosed: (listener: (id: WindowId) => void) => () => void;
}

// First non-null handle from the sources, tried in order. Stops early, destroying
// what it got, once `isCurrent` says the caller no longer wants the result.
export async function resolveFirst(
    sources: readonly MenuSource[],
    win: WindowInfo,
    isCurrent: () => boolean,
): Promise<MenuHandle | null> {
    for (const source of sources) {
        let handle: MenuHandle | null = null;
        try {
            handle = await source.resolve(win);
        } catch (e) {
            console.error(`unfold-global-menu: ${source.name} failed for ${win.appName}`, e);
        }
        if (!isCurrent()) {
            handle?.destroy();
            return null;
        }
        if (handle)
            return handle;
    }
    return null;
}

export class Controller {
    #state: BarState = {kind: 'empty'};
    #generation = 0;
    #disconnect: Array<() => void> = [];
    // Resolved menus by window, kept while the window is open so refocusing it is instant.
    readonly #menus = new Map<WindowId, {readonly win: WindowInfo; readonly handle: MenuHandle}>();
    readonly #sources: readonly MenuSource[];
    readonly #focus: FocusTracker;
    readonly #render: (state: BarState) => void;

    constructor(sources: readonly MenuSource[], focus: FocusTracker, render: (state: BarState) => void) {
        this.#sources = sources;
        this.#focus = focus;
        this.#render = render;
    }

    get state(): BarState {
        return this.#state;
    }

    start(): void {
        this.#disconnect = [this.#focus.onChanged(() => this.refresh()), this.#focus.onClosed(id => this.#evict(id))];
        this.refresh();
    }

    // Show the focused window's menu, from the cache or resolved from scratch.
    // Shell focus leaves the bar as is, so a click opening a menu does not tear it down.
    refresh(): void {
        const focus = this.#focus.focused();
        if (focus.kind !== 'shell')
            this.#show(focus);
    }

    // Drop cached menus of the matching windows; re-resolve the shown one if it matched.
    // A panel menu's grab (shell focus) keeps the bar on its window, which needs its new menu all the same.
    invalidate(match: (win: WindowInfo) => boolean): void {
        for (const [id, {win}] of this.#menus) {
            if (match(win))
                this.#evict(id);
        }
        if (this.#state.kind === 'empty' || !match(this.#state.win))
            return;
        const focus = this.#focus.focused();
        this.#show(focus.kind === 'shell' ? {kind: 'app', win: this.#state.win} : focus);
    }

    #show(focus: Exclude<Focus, {kind: 'shell'}>): void {
        const generation = ++this.#generation;
        if (focus.kind === 'none') {
            this.#set({kind: 'empty'});
            return;
        }
        const win = focus.win;
        const cached = this.#menus.get(win.id);
        if (cached) {
            this.#set({kind: 'menu', win, handle: cached.handle});
            return;
        }
        this.#set({kind: 'loading', win});
        const isCurrent = () => generation === this.#generation;
        void resolveFirst(this.#sources, win, isCurrent).then(handle => {
            if (!isCurrent()) {
                handle?.destroy();
                return;
            }
            if (!handle) {
                this.#set({kind: 'none', win});
                return;
            }
            this.#menus.set(win.id, {win, handle});
            handle.onChanged(() => {
                if (this.#state.kind === 'menu' && this.#state.handle === handle)
                    this.#render(this.#state);
            });
            this.#set({kind: 'menu', win, handle});
        });
    }

    stop(): void {
        this.#generation++;
        for (const disconnect of this.#disconnect)
            disconnect();
        this.#disconnect = [];
        for (const id of [...this.#menus.keys()])
            this.#evict(id);
        this.#set({kind: 'empty'});
    }

    #evict(id: WindowId): void {
        this.#menus.get(id)?.handle.destroy();
        this.#menus.delete(id);
    }

    #set(state: BarState): void {
        this.#state = state;
        this.#render(state);
    }
}
