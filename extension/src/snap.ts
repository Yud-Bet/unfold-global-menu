// SPDX-License-Identifier: GPL-2.0-or-later
// Snap facts the GTK module setup needs. Pure module.

// The key our desktop entry overrides carry, naming the snap they launch.
export const OVERRIDE_KEY = 'X-UnfoldGlobalMenuModule';

// snapd runs each app in a "snap.<instance>.<app>-<uuid>.scope" cgroup.
export function parseSnapName(cgroup: string): string | null {
    return cgroup.match(/\/snap\.([^./]+)\.[^/]+\.scope$/m)?.[1] ?? null;
}

// snapd's desktop entry for the snap, launched through `launcher` (which adds the module
// to GTK_MODULES) and marked with OVERRIDE_KEY so it can be found and removed later.
export function rewriteDesktopEntry(entry: string, launcher: string, snap: string): string {
    return entry.split('\n').flatMap(line => {
        if (line === '[Desktop Entry]')
            return [line, `${OVERRIDE_KEY}=${snap}`];
        if (line.startsWith('Exec='))
            return [line.replace(/(=|\s)\/snap\/bin\//, `$1${launcher} `)];
        return [line];
    }).join('\n');
}
