#!/usr/bin/python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Click a top-level menu button with a real (virtual) pointer and check the menu opens.

Opening the menu programmatically (menu.open()) skips the input grab a click takes, so
it hid the bug where a click blanked the bar. This goes through Clutter's input path.

Run: GM_BACKEND=x11 tools/nested.sh /usr/bin/python3 tools/click-repro.py OUT_DIR
Exit status 0 when every click left its menu open with no `render empty` in between.
"""

import json
import os
import subprocess
import sys
import time

from gi.repository import Gio, GLib

OUT = sys.argv[1]
HERE = os.path.dirname(os.path.abspath(__file__))
BUS = Gio.bus_get_sync(Gio.BusType.SESSION)
LOG = os.path.join(os.environ["GM_NESTED_DIR"], "shell.log")
os.makedirs(OUT, exist_ok=True)


def ev(js):
    ok, out = BUS.call_sync("org.gnome.Shell", "/org/gnome/Shell", "org.gnome.Shell", "Eval",
                            GLib.Variant("(s)", (js,)), GLib.VariantType("(bs)"),
                            Gio.DBusCallFlags.NONE, 10000, None).unpack()
    if not ok:
        raise RuntimeError(f"Eval failed: {out}")
    return json.loads(out) if out else None


def wait_for(pred, timeout=30, step=0.25):
    end = time.time() + timeout
    while time.time() < end:
        try:
            value = pred()
        except (GLib.Error, RuntimeError):
            value = None
        if value:
            return value
        time.sleep(step)
    return None


BUTTONS_JS = r"""Object.entries(Main.panel.statusArea)
    .filter(([role, b]) => role.startsWith('unfold-global-menu-') && b?.menu?.box && b.get_stage())
    .map(([, b]) => b.get_children().map(c => c.text).find(Boolean))"""

CLICK_JS = r"""(async () => {
    const Clutter = (await import('gi://Clutter')).default;
    const GLib = (await import('gi://GLib')).default;
    const b = Object.entries(Main.panel.statusArea)
        .filter(([role, b]) => role.startsWith('unfold-global-menu-') && b?.menu?.box && b.get_stage())
        .map(([, b]) => b).find(b => b.get_children().some(c => c.text === LABEL));
    if (!b) return 'no button';
    const [x, y] = b.get_transformed_position();
    const [w, h] = b.get_transformed_size();
    const seat = Clutter.get_default_backend().get_default_seat();
    globalThis.gmPointer ??= seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const t = GLib.get_monotonic_time();
    gmPointer.notify_absolute_motion(t, x + w / 2, y + h / 2);
    gmPointer.notify_button(t + 1000, Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
    gmPointer.notify_button(t + 60000, Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    return 'clicked';
})()"""

ROW_JS = r"""(() => {
    const text = a => a.text ?? a.get_children().map(text).find(Boolean);
    const ours = new Set(Object.entries(Main.panel.statusArea)
        .filter(([role, b]) => role.startsWith('unfold-global-menu-') && b).map(([, b]) => b.container));
    return Main.panel._leftBox.get_children().filter(c => ours.has(c)).map(c => text(c) ?? null);
})()"""

OPEN_JS = r"""(() => {
    const m = Main.panel.menuManager.activeMenu;
    if (!m || !m.isOpen) return null;
    const b = m.sourceActor;
    return {label: b.get_children().map(c => c.text).find(Boolean) ?? null, onStage: !!b.get_stage(),
            focus: global.display.focus_window?.get_wm_class() ?? null};
})()"""


def renders_since(offset):
    with open(LOG, errors="replace") as f:
        f.seek(offset)
        return [line.split("render ", 1)[1].strip() for line in f if "unfold-global-menu: render" in line]


def click(label):
    ev("(() => { const m = Main.panel.menuManager.activeMenu; if (m) m.close(false); return null; })()")
    time.sleep(0.5)
    offset = os.path.getsize(LOG)
    result = ev(CLICK_JS.replace("LABEL", json.dumps(label)))
    time.sleep(1.5)
    opened = ev(OPEN_JS)
    renders = renders_since(offset)
    # Closing the menu hands focus back to the same window, which must not reload its menu.
    ev("(() => { const m = Main.panel.menuManager.activeMenu; if (m) m.close(false); return null; })()")
    time.sleep(1.0)
    renders = renders_since(offset)
    ok = result == "clicked" and opened is not None and opened["label"] == label and opened["onStage"] \
        and not renders
    print(f"{'PASS' if ok else 'FAIL'} click [{label}]: {result}; open menu={opened}; renders={renders}", flush=True)
    return ok


def app(argv, wm_class, app_name, labels):
    proc = subprocess.Popen(argv, env=dict(os.environ, GDK_BACKEND="x11"),
                            stdout=open(os.path.join(OUT, f"{wm_class}.log"), "w"), stderr=subprocess.STDOUT)
    try:
        if not wait_for(lambda: all(label in (ev(BUTTONS_JS) or []) for label in labels)):
            print(f"FAIL {wm_class}: buttons {labels} never appeared; panel={ev(BUTTONS_JS)}", flush=True)
            return False
        row = ev(ROW_JS)
        named = bool(row) and row[0] == app_name
        print(f"{'PASS' if named else 'FAIL'} {wm_class}: panel row {row} starts with the app name {app_name!r}", flush=True)
        return all([named] + [click(label) for label in labels])
    finally:
        proc.terminate()
        proc.wait(5)
        time.sleep(1)


def main():
    if not wait_for(lambda: ev("1") == 1):
        raise SystemExit("shell never accepted Eval")
    results = [
        app(["/usr/bin/python3", os.path.join(HERE, "fake-dbusmenu-app.py")], "fake-dbusmenu-app", "Fake-dbusmenu-app", ["File", "View", "Go"]),
        app(["gnome-calculator"], "gnome-calculator", "Calculator", ["Calculator"]),
    ]
    print("SUMMARY", "PASS" if all(results) else "FAIL", flush=True)
    sys.exit(0 if all(results) else 1)


if __name__ == "__main__":
    main()
