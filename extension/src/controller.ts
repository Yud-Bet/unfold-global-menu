// The one owner of BarState. Pure module: focus tracking and rendering are injected.

import type {BarState, MenuHandle, MenuSource, WindowInfo} from './model.ts';

export type Focus =
    | { readonly kind: 'app'; readonly win: WindowInfo }
    | { readonly kind: 'none' } // nothing, or a non-app window (desktop, dock), has focus
    | { readonly kind: 'shell' }; // the shell holds focus (a menu's grab); the shown app is still open

export interface FocusTracker {
    readonly focused: () => Focus;
    // Returns a function that disconnects the listener.
    readonly onChanged: (listener: () => void) => () => void;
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
            console.error(`global-menu: ${source.name} failed for ${win.appName}`, e);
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
    #disconnect: (() => void) | null = null;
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
        this.#disconnect = this.#focus.onChanged(() => this.refresh());
        this.refresh();
    }

    // Re-resolve the focused window's menu from scratch.
    // Shell focus leaves the bar as is, so a click opening a menu does not tear it down.
    refresh(): void {
        const focus = this.#focus.focused();
        if (focus.kind === 'shell')
            return;
        const generation = ++this.#generation;
        if (focus.kind === 'none') {
            this.#set({kind: 'empty'});
            return;
        }
        const win = focus.win;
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
            handle.onChanged(() => {
                if (isCurrent())
                    this.#render(this.#state);
            });
            this.#set({kind: 'menu', win, handle});
        });
    }

    stop(): void {
        this.#generation++;
        this.#disconnect?.();
        this.#disconnect = null;
        this.#set({kind: 'empty'});
    }

    #set(state: BarState): void {
        if (this.#state.kind === 'menu')
            this.#state.handle.destroy();
        this.#state = state;
        this.#render(state);
    }
}
