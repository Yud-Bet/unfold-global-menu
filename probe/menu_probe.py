#!/usr/bin/python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Report which route can read each open window's menu: GMenuModel, dbusmenu, or AT-SPI.

X11 only. Run with --registrar SECONDS to own com.canonical.AppMenu.Registrar for that
long, so apps that only export dbusmenu when a registrar exists get a chance to register.
"""

import argparse
import json
import os
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from dataclasses import asdict, dataclass, field

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, Gio, GLib  # noqa: E402

REGISTRAR = "com.canonical.AppMenu.Registrar"
REGISTRAR_XML = """
<node><interface name="com.canonical.AppMenu.Registrar">
  <method name="RegisterWindow"><arg type="u" direction="in"/><arg type="o" direction="in"/></method>
  <method name="UnregisterWindow"><arg type="u" direction="in"/></method>
  <method name="GetMenuForWindow"><arg type="u" direction="in"/>
    <arg type="s" direction="out"/><arg type="o" direction="out"/></method>
</interface></node>"""
WINDOW_PROPS = [
    "_GTK_UNIQUE_BUS_NAME",
    "_GTK_MENUBAR_OBJECT_PATH",
    "_GTK_APP_MENU_OBJECT_PATH",
    "_GTK_APPLICATION_OBJECT_PATH",
    "_GTK_WINDOW_OBJECT_PATH",
    "_KDE_NET_WM_APPMENU_SERVICE_NAME",
    "_KDE_NET_WM_APPMENU_OBJECT_PATH",
]
SKIP_CLASSES = {"gjs.Gjs"}  # desktop-icons extension, not an app window
DBUS_TIMEOUT_MS = 2000


@dataclass
class Window:
    xid: int
    pid: int
    wm_class: str
    title: str
    props: dict = field(default_factory=dict)


@dataclass
class Route:
    route: str  # "gmenu" | "dbusmenu" | "actions" | "atspi"
    ok: bool
    top_level: list
    detail: str


@dataclass
class Row:
    window: Window
    routes: list


def list_windows():
    out = subprocess.run(["wmctrl", "-lpx"], capture_output=True, text=True, check=True).stdout
    windows = []
    for line in out.splitlines():
        xid, _desk, pid, wm_class, _host, *title = line.split(maxsplit=5) + [""]
        if wm_class in SKIP_CLASSES:
            continue
        windows.append(Window(int(xid, 16), int(pid), wm_class, title[0] if title else ""))
    return windows


def read_props(xid):
    out = subprocess.run(["xprop", "-id", str(xid), *WINDOW_PROPS], capture_output=True, text=True).stdout
    props = {}
    for line in out.splitlines():
        m = re.match(r'(\w+)\(\w+\) = "(.*)"', line)
        if m:
            props[m.group(1)] = m.group(2)
    return props


def call(bus, name, path, iface, method, args, reply):
    return bus.call_sync(name, path, iface, method, args, GLib.VariantType(reply),
                         Gio.DBusCallFlags.NONE, DBUS_TIMEOUT_MS, None).unpack()


def gmenu_labels(bus, name, path):
    """Top-level labels of an org.gtk.Menus export, with sections flattened."""
    (groups,) = call(bus, name, path, "org.gtk.Menus", "Start", GLib.Variant("(au)", ([0],)),
                     "(a(uuaa{sv}))")
    call(bus, name, path, "org.gtk.Menus", "End", GLib.Variant("(au)", ([0],)), "()")
    menus = {(g, m): items for g, m, items in groups}
    # Sections in other groups are not loaded by Start([0]); report what group 0 gives.

    def walk(key):
        labels = []
        for item in menus.get(key, []):
            if ":section" in item:
                labels += walk(tuple(item[":section"]))
            elif "label" in item:
                labels.append(item["label"])
        return labels

    return walk((0, 0))


def dbusmenu_labels(bus, name, path):
    _rev, (_id, _props, children) = call(
        bus, name, path, "com.canonical.dbusmenu", "GetLayout",
        GLib.Variant("(iias)", (0, 1, ["label", "visible"])), "(u(ia{sv}av))")
    labels = []
    for _cid, props, _ in children:
        if props.get("visible", True) and props.get("label"):
            labels.append(props["label"])
    return labels


def probe_gmenu(bus, win):
    name = win.props.get("_GTK_UNIQUE_BUS_NAME")
    paths = [win.props.get(p) for p in ("_GTK_MENUBAR_OBJECT_PATH", "_GTK_APP_MENU_OBJECT_PATH")]
    paths = [p for p in paths if p]
    if not name or not paths:
        return Route("gmenu", False, [], "window has no _GTK_*_OBJECT_PATH properties")
    labels, errors = [], []
    for path in paths:
        try:
            labels += gmenu_labels(bus, name, path)
        except GLib.Error as e:
            errors.append(f"{path}: {e.message}")
    detail = f"{name} {' '.join(paths)}" + (f" errors: {errors}" if errors else "")
    return Route("gmenu", bool(labels), labels, detail)


def probe_dbusmenu(bus, win, registered):
    if registered and win.xid in registered:
        name, path = registered[win.xid]
        how = "registered with probe registrar"
    elif "_KDE_NET_WM_APPMENU_SERVICE_NAME" in win.props:
        name = win.props["_KDE_NET_WM_APPMENU_SERVICE_NAME"]
        path = win.props.get("_KDE_NET_WM_APPMENU_OBJECT_PATH", "/MenuBar")
        how = "_KDE_NET_WM_APPMENU_* window properties"
    else:
        hint = "" if registered is not None else "; no registrar was running, rerun with --registrar 10"
        return Route("dbusmenu", False, [], "not registered and no _KDE_NET_WM_APPMENU_* properties" + hint)
    try:
        labels = dbusmenu_labels(bus, name, path)
    except GLib.Error as e:
        return Route("dbusmenu", False, [], f"{how}, {name} {path}: {e.message}")
    return Route("dbusmenu", bool(labels), labels, f"{how}, {name} {path}")


SYSTEM_LIB_DIRS = ("/usr/lib/x86_64-linux-gnu", "/lib/x86_64-linux-gnu", "/usr/lib64", "/lib64")
MIN_MENU_ITEMS = 3
MIN_ACTION_HIT = 0.5


def exported_actions(bus, name, win):
    """{"app.quit": enabled, "win.new-tab": enabled, ...} from org.gtk.Actions."""
    actions = {}
    for prefix, prop in (("app", "_GTK_APPLICATION_OBJECT_PATH"), ("win", "_GTK_WINDOW_OBJECT_PATH")):
        path = win.props.get(prop)
        if not path:
            continue
        (described,) = call(bus, name, path, "org.gtk.Actions", "DescribeAll", None, "(a{s(bgav)})")
        for action, (enabled, _ptype, _state) in described.items():
            actions[f"{prefix}.{action}"] = enabled
    return actions


def resource_files(pid):
    """The executable plus app-specific shared objects mapped into the process."""
    root = f"/proc/{pid}/root"
    files = [f"/proc/{pid}/exe"]
    with open(f"/proc/{pid}/maps") as maps:
        libs = {line.split()[-1] for line in maps if ".so" in line}
    files += sorted(root + lib for lib in libs
                    if lib.startswith("/") and os.path.dirname(lib) not in SYSTEM_LIB_DIRS)
    return files


def resource_menus(path):
    """[(resource, menu_id, [(label, action)])] from every .ui file compiled into `path`."""
    listing = subprocess.run(["gresource", "list", path], capture_output=True, text=True).stdout
    menus = []
    for res in listing.split():
        if not res.endswith(".ui"):
            continue
        xml = subprocess.run(["gresource", "extract", path, res], capture_output=True).stdout
        try:
            root = ET.fromstring(xml)
        except ET.ParseError:
            continue
        for menu in root.iter("menu"):
            items = [(i.findtext("attribute[@name='label']"), i.findtext("attribute[@name='action']"))
                     for i in menu.iter("item")]
            items = [(label, action) for label, action in items if label and action]
            if items:
                menus.append((res, menu.get("id"), items))
    return menus


def probe_actions(bus, win):
    name = win.props.get("_GTK_UNIQUE_BUS_NAME")
    if not name or "_GTK_APPLICATION_OBJECT_PATH" not in win.props:
        return Route("actions", False, [], "window has no GApplication object path")
    try:
        actions = exported_actions(bus, name, win)
    except GLib.Error as e:
        return Route("actions", False, [], f"DescribeAll failed: {e.message}")
    matched = []
    for path in resource_files(win.pid):
        for res, menu_id, items in resource_menus(path):
            live = [(label, action) for label, action in items if action in actions]
            if len(items) >= MIN_MENU_ITEMS and len(live) / len(items) >= MIN_ACTION_HIT:
                matched.append((res, menu_id, items, live))
    if not matched:
        return Route("actions", False, [], f"{len(actions)} actions exported, no compiled menu uses them")
    labels, notes = [], []
    for res, menu_id, items, live in matched:
        labels += [label.replace("_", "") + ("" if actions[a] else " (disabled)") for label, a in live]
        dead = [a for _, a in items if a not in actions]
        notes.append(f"{os.path.basename(res)}#{menu_id} {len(live)}/{len(items)}"
                     + (f" unexported: {dead}" if dead else ""))
    return Route("actions", True, labels, "; ".join(notes))


def atspi_apps_by_pid():
    desktop = Atspi.get_desktop(0)
    apps = {}
    for i in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(i)
        try:
            apps.setdefault(app.get_process_id(), []).append(app)
        except GLib.Error:
            pass
    return apps


def find_roles(node, roles, depth, found, missing):
    if depth < 0:
        return found
    if node is None:
        missing[0] += 1  # child slot exists but the toolkit returned no object
        return found
    try:
        role = node.get_role()
        if role in roles:
            found.append(node)
            if role == Atspi.Role.MENU_BAR:
                return found  # labels come from its children, no need to descend
        for i in range(min(node.get_child_count(), 200)):
            find_roles(node.get_child_at_index(i), roles, depth - 1, found, missing)
    except GLib.Error:
        pass
    return found


def probe_atspi(win, apps):
    candidates = apps.get(win.pid, [])
    if not candidates:
        return Route("atspi", False, [], "no AT-SPI application for this pid")
    roles = {Atspi.Role.MENU_BAR, Atspi.Role.PUSH_BUTTON, Atspi.Role.TOGGLE_BUTTON}
    nodes, missing = [], [0]
    for app in candidates:
        find_roles(app, roles, 40, nodes, missing)
    bars = [n for n in nodes if n.get_role() == Atspi.Role.MENU_BAR]
    labels = []
    for bar in bars:
        for i in range(bar.get_child_count()):
            name = bar.get_child_at_index(i).get_name()
            if name:
                labels.append(name)
    if labels:
        return Route("atspi", True, labels, f"{len(bars)} menu bar(s) in accessibility tree")
    menu_buttons = sorted({n.get_name() for n in nodes
                           if n.get_role() != Atspi.Role.MENU_BAR and re.search(r"\bMenu$", n.get_name() or "")})
    if menu_buttons:
        return Route("atspi", False, [], f"no menu bar; menu buttons found: {menu_buttons}")
    if missing[0]:
        return Route("atspi", False, [], f"{missing[0]} window(s) expose no accessible children; "
                     "Chromium/Electron build the tree only if a screen reader is detected at launch")
    return Route("atspi", False, [], f"app exposed {len(nodes)} buttons, no menu bar")


def run_registrar(bus, seconds):
    """Own the registrar name for `seconds`, return {xid: (sender, path)} of registrations."""
    registered = {}
    node = Gio.DBusNodeInfo.new_for_xml(REGISTRAR_XML)

    def on_call(_conn, sender, _path, _iface, method, params, invocation):
        if method == "RegisterWindow":
            xid, path = params.unpack()
            registered[xid] = (sender, path)
            invocation.return_value(None)
        elif method == "UnregisterWindow":
            registered.pop(params.unpack()[0], None)
            invocation.return_value(None)
        else:
            sender_, path = registered.get(params.unpack()[0], ("", "/"))
            invocation.return_value(GLib.Variant("(so)", (sender_, path)))

    reg_id = bus.register_object("/com/canonical/AppMenu/Registrar", node.interfaces[0], on_call)
    loop = GLib.MainLoop()
    acquired = []

    def lost(*_):
        if not acquired:
            print("registrar name is owned by another process, skipping registrar mode", file=sys.stderr)
            loop.quit()

    owner = Gio.bus_own_name_on_connection(bus, REGISTRAR, Gio.BusNameOwnerFlags.DO_NOT_QUEUE,
                                           lambda *_: acquired.append(True), lost)
    GLib.timeout_add_seconds(seconds, loop.quit)
    print(f"owning {REGISTRAR} for {seconds}s; launch or restart apps now", file=sys.stderr)
    loop.run()
    Gio.bus_unown_name(owner)
    bus.unregister_object(reg_id)
    return registered


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--registrar", type=int, default=0, metavar="SECONDS")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    bus = Gio.bus_get_sync(Gio.BusType.SESSION)
    registered = run_registrar(bus, args.registrar) if args.registrar else None
    Atspi.init()
    apps = atspi_apps_by_pid()

    rows = []
    for win in list_windows():
        win.props = read_props(win.xid)
        rows.append(Row(win, [probe_gmenu(bus, win), probe_dbusmenu(bus, win, registered),
                              probe_actions(bus, win),
                              probe_atspi(win, apps)]))

    if args.json:
        print(json.dumps([asdict(r) for r in rows], indent=2))
        return
    for row in rows:
        w = row.window
        print(f"\n{w.wm_class}  pid={w.pid}  xid={w.xid:#x}  {w.title[:60]!r}")
        for r in row.routes:
            mark = "OK  " if r.ok else "--  "
            menus = ", ".join(r.top_level[:8]) + (" ..." if len(r.top_level) > 8 else "")
            print(f"  {mark}{r.route:9} {menus or r.detail}")


if __name__ == "__main__":
    main()
