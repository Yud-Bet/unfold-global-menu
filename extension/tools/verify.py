#!/usr/bin/python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Drive the nested shell started by tools/nested.sh: launch test apps, read the
panel the extension rendered (the real St actors, via org.gnome.Shell.Eval),
activate one harmless item per app, and screenshot the nested window.

Run as: tools/nested.sh python3 tools/verify.py OUT_DIR
"""

import json
import os
import subprocess
import sys
import time

from gi.repository import Gio, GLib

OUT = sys.argv[1]
BUS = Gio.bus_get_sync(Gio.BusType.SESSION)
HERE = os.path.dirname(os.path.abspath(__file__))
os.makedirs(OUT, exist_ok=True)
REPORT = []


def log(msg):
    print(msg, flush=True)
    REPORT.append(msg)


def ev(js):
    ok, out = BUS.call_sync("org.gnome.Shell", "/org/gnome/Shell", "org.gnome.Shell", "Eval",
                            GLib.Variant("(s)", (js,)), GLib.VariantType("(bs)"),
                            Gio.DBusCallFlags.NONE, 10000, None).unpack()
    if not ok:
        raise RuntimeError(f"Eval failed: {out}\n{js}")
    return json.loads(out) if out else None


# Reads the extension's buttons back out of Main.panel, in panel order.
DUMP_JS = r"""
(async () => {
    const PopupMenu = await import('resource:///org/gnome/shell/ui/popupMenu.js');
    const St = (await import('gi://St')).default;
    const text = actor => actor instanceof St.Label ? actor.text
        : actor.get_children().map(text).filter(Boolean).join(' | ');
    const items = menu => menu._getMenuItems().map(item => {
        if (item instanceof PopupMenu.PopupSeparatorMenuItem) return '---';
        const o = {label: item.label?.text ?? text(item), sensitive: item.sensitive};
        if (item._ornament !== PopupMenu.Ornament.HIDDEN) o.ornament = item._ornament;
        return o;
    });
    const box = Main.panel._leftBox.get_children();
    return Object.entries(Main.panel.statusArea)
        .filter(([role, b]) => role.startsWith('unfold-global-menu-') && b)
        .sort(([, a], [, b]) => box.indexOf(a.container) - box.indexOf(b.container))
        .map(([role, b]) => ({index: box.indexOf(b.container), label: text(b),
            items: b.menu._getMenuItems ? items(b.menu) : null}));
})()
"""


def dump():
    return ev(DUMP_JS)


FIND_JS = r"""
const findButton = label => Object.entries(Main.panel.statusArea)
    .filter(([role, b]) => role.startsWith('unfold-global-menu-') && b)
    .map(([, b]) => b).find(b => b.accessible_name === label || b.get_children().some(c => c.text === label));
const findItem = (menu, path) => {
    const [head, ...rest] = path;
    const item = menu._getMenuItems().find(i => i.label?.text.replace(/(…|[.]{3})$/, '') === head);
    if (!item || rest.length === 0) return item;
    item.activate(null); // a submenu item opens its submenu beside it
    const sub = Main.uiGroup.get_children().map(a => a._delegate).find(m => m?.sourceActor === item && m.isOpen);
    return sub && findItem(sub, rest);
};
"""


def open_menu(top):
    return ev(f"""{FIND_JS} (() => {{ const b = findButton({json.dumps(top)}); if (!b) return false;
        b.menu.open(false); return true; }})()""")


def shows_item(path):
    """Whether the panel's `path[0]` button holds the item `path[1]`, read without opening it."""
    return ev(f"""{FIND_JS} (() => {{ const b = findButton({json.dumps(path[0])});
        return !!b && b.menu._getMenuItems().some(i =>
            i.label?.text.replace(/(…|[.]{3})$/, '') === {json.dumps(path[1])}); }})()""")


def close_menus():
    ev("(() => { const m = Main.panel.menuManager.activeMenu; if (m) m.close(false); return null; })()")


def activate(path):
    """Open the top-level menu, walk to the item through submenus, activate it like a click."""
    return ev(f"""{FIND_JS} (async () => {{ const b = findButton({json.dumps(path[0])}); if (!b) return 'no button';
        const Clutter = (await import('gi://Clutter')).default;
        b.menu.open(false);
        const item = findItem(b.menu, {json.dumps(path[1:])});
        if (!item) return 'no item';
        item.activate(Clutter.get_current_event());
        return 'activated'; }})()""")


def windows():
    return ev("""global.get_window_actors().map(a => a.meta_window)
        .filter(w => w.get_window_type() === 0)
        .map(w => ({wmClass: w.get_wm_class(), title: w.get_title(), client: w.get_client_type(),
            focused: w === global.display.focus_window}))""")


def wait_for(pred, timeout=20, step=0.25):
    end = time.time() + timeout
    while time.time() < end:
        value = pred()
        if value:
            return value
        time.sleep(step)
    return None


def describe(entries, depth=0):
    lines = []
    for e in entries:
        pad = "  " * depth
        if e == "---":
            lines.append(pad + "---")
            continue
        mark = {0: "[ ] ", 1: "(*) ", 2: "[x] ", 4: "( ) "}.get(e.get("ornament"), "")
        lines.append(f"{pad}{mark}{e['label']}{'' if e['sensitive'] else ' (insensitive)'}")
        lines += describe(e.get("children") or [], depth + 1)
    return lines


def show_panel(title):
    entries = dump()
    log(f"--- panel for {title}: {[e['label'] for e in entries]}")
    for e in entries:
        log(f"[{e['label']}]")
        log("\n".join("  " + line for line in describe(e["items"] or [])))
    return entries


def screenshot(name):
    path = os.path.join(OUT, f"{name}.png")
    if not os.environ.get("GM_HOST_DISPLAY"):
        # Headless: no host window to grab, so ask the shell itself (unsafe mode allows it).
        ok, _ = BUS.call_sync("org.gnome.Shell.Screenshot", "/org/gnome/Shell/Screenshot",
                              "org.gnome.Shell.Screenshot", "Screenshot",
                              GLib.Variant("(bbs)", (False, False, path)), GLib.VariantType("(bs)"),
                              Gio.DBusCallFlags.NONE, 10000, None).unpack()
        log(f"screenshot {path}: {'ok' if ok else 'failed'}")
        return
    env = {k: v for k, v in os.environ.items() if k not in ("WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS")}
    env["DISPLAY"] = os.environ["GM_HOST_DISPLAY"]
    r = subprocess.run(["/usr/bin/python3", os.path.join(HERE, "shot.py"), path],
                       env=env, capture_output=True, text=True)
    log(f"screenshot {path}: {r.stdout.strip() or r.stderr.strip()}")


PROCS = []


def launch(argv, extra_env=None):
    env = dict(os.environ, **(extra_env or {}))
    out = open(os.path.join(OUT, f"{os.path.basename(argv[0])}.log"), "w")
    PROCS.append(subprocess.Popen(argv, env=env, stdout=out, stderr=subprocess.STDOUT))


def menu_for(wm_class, title, label):
    """Wait for a just-launched window of `wm_class` to take focus as it maps, then for the
    panel to show its menu, which has a button `label`."""
    # The focus may be on the app's dialog (Transmission's first-run notice), whose class differs:
    # match the window it belongs to, as the extension does.
    root_class = """(() => { let w = global.display.focus_window;
        while (w?.get_transient_for()) w = w.get_transient_for();
        return w?.get_wm_class() ?? ''; })()"""
    if not wait_for(lambda: (ev(root_class) or "").startswith(wm_class), timeout=45):
        log(f"FAIL {title}: no focused window with class {wm_class}; windows={windows()}")
        return None
    entries = wait_for(lambda: (lambda d: d if any(e["label"] == label for e in d)
                                and any(e["items"] is not None for e in d) else None)(dump()), timeout=15)
    if not entries:
        log(f"FAIL {title}: no {label} menu rendered; panel={dump()}")
        return None
    return show_panel(title)


def focus_oldest(wm_class):
    """Focus the first-opened window of a class, so repeated calls hit the same window."""
    return ev(f"""(() => {{ const w = global.get_window_actors().map(a => a.meta_window)
        .filter(w => w.get_window_type() === 0 && (w.get_wm_class() ?? '').startsWith({json.dumps(wm_class)}))
        .sort((a, b) => a.get_stable_sequence() - b.get_stable_sequence())[0];
        if (!w) return false; w.activate(global.get_current_time()); return true; }})()""")


def has_button(label):
    return any(e["label"] == label and e["items"] for e in dump())


def check_refocus(title, wm_class, label, other_class, other_label, budget=0.1):
    """Show a window's menu, switch away, switch back: the menu must come back from the
    cache, within `budget` seconds and without a new `render loading` line in shell.log."""
    shell_log = os.path.join(os.environ["GM_NESTED_DIR"], "shell.log")
    for cls, lbl in ((wm_class, label), (other_class, other_label)):
        focus_oldest(cls)
        if not wait_for(lambda: has_button(lbl), timeout=15):
            log(f"FAIL {title}: {lbl} menu never rendered for {cls}; panel={dump()}")
            return False
    time.sleep(0.5)
    offset = os.path.getsize(shell_log)
    start = time.monotonic()
    focus_oldest(wm_class)
    elapsed = None
    while time.monotonic() - start < 2:
        if has_button(label):
            elapsed = time.monotonic() - start
            break
    time.sleep(0.5)
    with open(shell_log, errors="replace") as f:
        f.seek(offset)
        loading = [line.strip() for line in f if "render loading" in line]
    ok = elapsed is not None and elapsed <= budget and not loading
    shown = "never" if elapsed is None else f"{elapsed * 1000:.0f}ms"
    log(f"{'PASS' if ok else 'FAIL'} {title}: {label} shown after {shown} (budget {budget * 1000:.0f}ms); "
        f"loading lines={loading}")
    return ok


def wait_for_shell():
    def ready():
        try:
            return ev("1") == 1
        except (GLib.Error, RuntimeError):
            return False
    if not wait_for(ready, timeout=30):
        raise SystemExit("nested shell never accepted Eval")
    # A stage grab (the startup Overview, say) stops Mutter from focusing windows as they map.
    if not wait_for(lambda: ev("global.stage.get_grab_actor() === null"), timeout=10):
        raise SystemExit(f"the shell holds a stage grab ({ev('String(global.stage.get_grab_actor())')}), "
                         "so new windows would not take focus")


def window_count():
    """Every mapped window, dialogs included (About boxes are dialogs, not normal windows)."""
    return ev("global.get_window_actors().length")


def check(title, path, observe):
    """Activate `path` from the panel and wait for `observe()` to turn truthy."""
    # An app's submenus can land after its top-level buttons (LibreOffice's took 1.3 s on a
    # loaded Ubuntu 24.10 VM), so click only once the panel shows the item.
    wait_for(lambda: shows_item(path), timeout=5)
    result = activate(path)
    close_menus()
    seen = wait_for(observe, timeout=10)
    log(f"{'PASS' if seen else 'FAIL'} {title}: activate {' > '.join(path)} -> {result}; observed={seen!r}")
    return bool(seen)


def explore():
    wait_for_shell()
    here = os.path.dirname(os.path.abspath(__file__))
    # Every check fails until it runs and passes, so a check skipped on the way fails too.
    results = dict.fromkeys(["actions/Nautilus", "actions/Calculator", "actions/SystemMonitor",
                             "gmenu/LibreOffice", "cache/Nautilus"], False)

    # actions route: GTK4 hamburger menu built from compiled .ui + exported actions
    launch(["nautilus", "--new-window"])
    if menu_for("org.gnome.Nautilus", "Nautilus", "Files"):
        before = window_count()
        results["actions/Nautilus"] = check("actions/Nautilus", ["Files", "New Window"],
                                            lambda: window_count() > before)
        screenshot("nautilus")

    # actions route, stateful radio action: the ornament must move after activation
    launch(["gnome-calculator"])
    if menu_for("org.gnome.Calculator", "Calculator", "Calculator"):
        def advanced_on():
            for e in dump():
                for i in e["items"] or []:
                    if isinstance(i, dict) and i.get("label") == "Fixed" and i.get("ornament") in (1, 2):
                        return True
            return False
        results["actions/Calculator"] = check("actions/Calculator", ["Calculator", "Fixed"], advanced_on)
        show_panel("Calculator after Fixed")

    # actions route, menus in a standalone .gresource file the app loads at runtime, not in its binary
    launch(["gnome-system-monitor"])
    if menu_for("org.gnome.SystemMonitor", "System Monitor", "System Monitor"):
        before = window_count()
        results["actions/SystemMonitor"] = check("actions/SystemMonitor", ["System Monitor", "Search for Open Files"],
                                                 lambda: window_count() > before)

    # gmenu route, render only: Transmission's menubar names win.* actions its window never
    # exports (org.gtk.Actions.List is empty), so every item must render insensitive.
    launch(["transmission-gtk"])
    menu_for("com.transmissionbt.transmission", "Transmission", "Torrent")

    # gmenu route with live actions: LibreOffice exports menubar and window actions
    launch(["libreoffice", "--norestore", "--nologo"])
    if menu_for("libreoffice", "LibreOffice", "LibreOffice"):
        before = window_count()
        results["gmenu/LibreOffice"] = check("gmenu/LibreOffice", ["Help", "About LibreOffice"],
                                             lambda: window_count() > before)
        screenshot("libreoffice")
        results["cache/Nautilus"] = check_refocus("cache/Nautilus", "org.gnome.Nautilus", "Files",
                                                  "libreoffice", "Help")

    # dbusmenu route: not here. Nested Mutter 46 segfaults in its Wayland dispatch as soon as an
    # Xwayland window takes focus, with or without this extension (seen with Chrome and with
    # tools/fake-dbusmenu-app.py). tools/dbusmenu-check.js covers that route instead.

    log(f"SUMMARY {json.dumps(results)}")
    log(json.dumps(windows()))
    return all(results.values())


if __name__ == "__main__":
    try:
        passed = explore()
    finally:
        for p in PROCS:
            p.terminate()
        for p in PROCS:
            try:
                p.wait(5)
            except subprocess.TimeoutExpired:
                p.kill()
    sys.exit(0 if passed else 1)
