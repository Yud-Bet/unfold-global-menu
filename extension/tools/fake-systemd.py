#!/usr/bin/python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Stand-in for the systemd user manager on the nested session's private bus.

gnome-shell sees it runs inside a systemd unit and asks systemd to start
gnome-session-x11-services-ready.target before it brings up Xwayland. The
private bus has no systemd, so Xwayland would fail. This answers StartUnit and
StopUnit with a job that finishes "done" right away, and starts nothing.
"""

from gi.repository import Gio, GLib

XML = """<node><interface name="org.freedesktop.systemd1.Manager">
  <method name="StartUnit"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="o" direction="out"/></method>
  <method name="StopUnit"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="o" direction="out"/></method>
  <signal name="JobRemoved"><arg type="u"/><arg type="o"/><arg type="s"/><arg type="s"/></signal>
</interface></node>"""
PATH = "/org/freedesktop/systemd1"
bus = Gio.bus_get_sync(Gio.BusType.SESSION)
jobs = [0]


def on_call(conn, _sender, _path, iface, method, params, invocation):
    if method not in ("StartUnit", "StopUnit"):
        invocation.return_dbus_error("org.freedesktop.DBus.Error.UnknownMethod", method)
        return
    unit = params.unpack()[0]
    jobs[0] += 1
    job = f"{PATH}/job/{jobs[0]}"
    invocation.return_value(GLib.Variant("(o)", (job,)))

    def done(job_id=jobs[0]):
        conn.emit_signal(None, PATH, iface, "JobRemoved", GLib.Variant("(uoss)", (job_id, job, unit, "done")))
        return GLib.SOURCE_REMOVE

    GLib.timeout_add(50, done)


bus.register_object(PATH, Gio.DBusNodeInfo.new_for_xml(XML).interfaces[0], on_call)
Gio.bus_own_name_on_connection(bus, "org.freedesktop.systemd1", Gio.BusNameOwnerFlags.NONE, None, None)
GLib.MainLoop().run()
