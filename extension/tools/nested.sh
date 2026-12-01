#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Run the extension in a nested GNOME Shell (Wayland, with Xwayland) on a private
# session bus, with dconf and the extension install isolated under $GM_NESTED_DIR.
# Usage: tools/nested.sh [command...]
#   With a command: run it inside the session once the shell is up (env has
#   WAYLAND_DISPLAY, DISPLAY, GM_NESTED_DIR), then stop the shell.
#   Without: run until the nested window is closed.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
base=${GM_NESTED_DIR:-${TMPDIR:-/tmp}/unfold-global-menu-nested}
# Start with an empty cache: a run killed mid-index leaves a Tracker database that hangs
# Nautilus at startup ("Failed to register: Timeout was reached").
rm -rf "$base/cache"
mkdir -p "$base/config" "$base/data/dbus-1/services" "$base/cache"
# The host's gnome-keyring-daemon --start hands off to the keyring already running and never
# owns org.freedesktop.secrets on the private bus, so the portal, and Nautilus waiting on it,
# stall 25 s at their first start. Make the activation fail at once.
printf '[D-BUS Service]\nName=org.freedesktop.secrets\nExec=/bin/false\n' > "$base/data/dbus-1/services/org.freedesktop.secrets.service"
# Set before dbus-run-session so the private bus and the dconf service it activates inherit them.
export XDG_CONFIG_HOME="$base/config" XDG_DATA_HOME="$base/data" XDG_CACHE_HOME="$base/cache" GM_NESTED_DIR="$base"
unset DBUS_SESSION_BUS_ADDRESS
exec dbus-run-session -- sh "$here/nested-inner.sh" "$@"
