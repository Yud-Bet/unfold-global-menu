#!/usr/bin/python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""An X11 window that publishes a menu with libdbusmenu-glib and registers it with
com.canonical.AppMenu.Registrar, like Chrome, Electron and Qt apps do. Each click
prints `clicked <label>` so tools/verify.py can see activation land.
"""

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
gi.require_version("GdkX11", "3.0")
gi.require_version("Dbusmenu", "0.4")
from gi.repository import Dbusmenu, GdkX11, Gio, GLib, Gtk  # noqa: E402

REGISTRAR = "com.canonical.AppMenu.Registrar"
PATH = "/MenuBar"


def item(label, **props):
    mi = Dbusmenu.Menuitem.new()
    mi.property_set(Dbusmenu.MENUITEM_PROP_LABEL, label)
    for key, value in props.items():
        if isinstance(value, bool):
            mi.property_set_bool(key, value)
        elif isinstance(value, int):
            mi.property_set_int(key, value)
        else:
            mi.property_set(key, value)
    mi.connect("item-activated", lambda *_: print(f"clicked {label}", flush=True))
    return mi


def separator():
    mi = Dbusmenu.Menuitem.new()
    mi.property_set(Dbusmenu.MENUITEM_PROP_TYPE, Dbusmenu.CLIENT_TYPES_SEPARATOR)
    return mi


def submenu(label, children):
    mi = item(label)
    mi.property_set(Dbusmenu.MENUITEM_PROP_CHILD_DISPLAY, Dbusmenu.MENUITEM_CHILD_DISPLAY_SUBMENU)
    for child in children:
        mi.child_append(child)
    return mi


def build_root():
    root = Dbusmenu.Menuitem.new()
    root.child_append(submenu("_File", [item("_New"), item("_Open…"), separator(),
                                        item("_Quit", **{"enabled": False})]))
    root.child_append(submenu("_View", [
        item("Show _Toolbar", **{"toggle-type": "checkmark", "toggle-state": 1}),
        submenu("_Zoom", [item("Zoom _In"), item("Zoom _Out")]),
    ]))
    # Like Electron: Go starts empty and fills only when the client sends AboutToShow,
    # and so does its History submenu.
    root.child_append(lazy("_Go", lambda: [item("_Back"), item("_Forward"), separator(),
                                           lazy("_History", lambda: [item("_Today"), item("_Yesterday")])]))
    return root


def lazy(label, children):
    mi = item(label)
    mi.property_set(Dbusmenu.MENUITEM_PROP_CHILD_DISPLAY, Dbusmenu.MENUITEM_CHILD_DISPLAY_SUBMENU)

    def fill(*_):
        if not mi.get_children():
            for child in children():
                mi.child_append(child)
    mi.connect("about-to-show", fill)
    return mi


def main():
    server = Dbusmenu.Server.new(PATH)
    server.set_root(build_root())

    win = Gtk.Window(title="Fake dbusmenu app")
    win.set_wmclass("fake-dbusmenu-app", "Fake-dbusmenu-app")
    win.set_default_size(400, 200)
    win.connect("destroy", Gtk.main_quit)
    win.show_all()
    xid = GdkX11.X11Window.get_xid(win.get_window())
    bus = Gio.bus_get_sync(Gio.BusType.SESSION)

    def register(*_):
        bus.call(REGISTRAR, "/com/canonical/AppMenu/Registrar", REGISTRAR, "RegisterWindow",
                 GLib.Variant("(uo)", (xid, PATH)), None, Gio.DBusCallFlags.NONE, -1, None, None)
        print(f"registered xid={xid:#x}", flush=True)

    Gio.bus_watch_name_on_connection(bus, REGISTRAR, Gio.BusNameWatcherFlags.NONE, register, None)
    Gtk.main()


if __name__ == "__main__":
    main()
