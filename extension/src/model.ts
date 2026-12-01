// SPDX-License-Identifier: GPL-2.0-or-later
// The one menu shape every source produces and the renderer consumes.
// Pure module: no gi:// imports, so tests run under plain node.

export type MenuItemId = string & { readonly __brand: 'MenuItemId' };

export type Toggle = { readonly type: 'check' | 'radio'; readonly on: boolean };

export type MenuItem =
    | {
          readonly kind: 'action';
          readonly id: MenuItemId;
          readonly label: string; // mnemonic underscores already stripped
          readonly enabled: boolean;
          readonly toggle: Toggle | null;
          readonly accel: string | null;
      }
    | {
          readonly kind: 'submenu';
          readonly id: MenuItemId;
          readonly label: string;
          readonly enabled: boolean;
          readonly children: readonly MenuItem[];
      }
    | { readonly kind: 'separator'; readonly id: MenuItemId };

export type SourceName = 'dbusmenu' | 'gmenu' | 'actions';

// A live menu for one window. The source owns its D-Bus subscriptions and
// calls `onChanged` listeners with a fresh tree; `destroy` drops them all.
export interface MenuHandle {
    readonly source: SourceName;
    readonly items: () => readonly MenuItem[];
    readonly activate: (id: MenuItemId) => void;
    // Called right before a submenu opens; dbusmenu apps fill menus lazily.
    readonly aboutToShow: (id: MenuItemId) => void;
    // Called when a top-level menu closes; apps that update menus as they show them hide them here.
    readonly closed: (id: MenuItemId) => void;
    readonly onChanged: (listener: () => void) => void;
    readonly destroy: () => void;
}

export type WindowId = number & { readonly __brand: 'WindowId' };

// What a source needs to know about a window, read once from Meta.Window at the boundary.
export interface WindowInfo {
    readonly id: WindowId;
    readonly pid: number | null; // null when Mutter does not know the app's process
    readonly xid: number | null; // null for native Wayland windows
    readonly wmClass: string | null;
    readonly snap: string | null; // snap instance name when the app runs as a snap
    readonly appName: string;
    readonly gtk: {
        readonly busName: string;
        readonly menubarPath: string | null;
        readonly appMenuPath: string | null;
        readonly applicationPath: string | null;
        readonly windowPath: string | null;
    } | null;
}

export interface MenuSource {
    readonly name: SourceName;
    // Resolve to null when this route has nothing for the window. Never throws.
    readonly resolve: (win: WindowInfo) => Promise<MenuHandle | null>;
}

// What the panel shows for the focused window.
export type BarState =
    | { readonly kind: 'empty' } // no focused app window
    | { readonly kind: 'loading'; readonly win: WindowInfo }
    | { readonly kind: 'menu'; readonly win: WindowInfo; readonly handle: MenuHandle }
    | { readonly kind: 'none'; readonly win: WindowInfo };
