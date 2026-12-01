#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Inside the private bus. See nested.sh.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
sh "$here/pack.sh" >/dev/null && gnome-extensions install --force "$here"/../build/*.shell-extension.zip
kit="$XDG_DATA_HOME/gnome-shell/extensions/unfold-global-menu-testkit@local"
mkdir -p "$kit" && cp "$here/testkit/metadata.json" "$here/testkit/extension.js" "$kit/"
gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.shell enabled-extensions "${GM_EXTENSIONS:-['unfold-global-menu@yud-bet', 'unfold-global-menu-testkit@local']}"
# Ubuntu's session mode, inherited from the host, adds Desktop Icons and Ubuntu Dock, which
# both start Nautilus as a D-Bus service when the shell comes up. A test's own Nautilus launch
# then hands its window to that half-started instance, which often never opens it.
gsettings set org.gnome.shell disabled-extensions "['ding@rastersoft.com', 'ubuntu-dock@ubuntu.com']"
gsettings set org.gnome.shell welcome-dialog-last-shown-version '999'
# Lets a shell newer than metadata.json's shell-version load the extension, to test a port.
gsettings set org.gnome.shell disable-extension-version-validation "${GM_ANY_VERSION:-false}"
gsettings set org.gnome.desktop.interface enable-animations false

/usr/bin/python3 "$here/fake-systemd.py" &
fake_systemd=$!
log="$GM_NESTED_DIR/shell.log"
# Makes the extension log each render, which verify.py and click-repro.py read from shell.log.
export UNFOLD_GLOBAL_MENU_DEBUG=1
export GM_HOST_DISPLAY="${DISPLAY:-}" GM_HOST_XAUTHORITY="${XAUTHORITY:-}"
if [ "${GM_BACKEND:-wayland}" = x11 ]; then
    # X11 session like the user's: gnome-shell as the window manager of a Xephyr server.
    xdisplay=":$((50 + $$ % 40))"
    Xephyr "$xdisplay" -screen 1280x800 -ac -nolisten tcp >"$GM_NESTED_DIR/xephyr.log" 2>&1 &
    xserver=$!
    for _ in $(seq 50); do [ -e "/tmp/.X11-unix/X${xdisplay#:}" ] && break; sleep 0.1; done
    unset WAYLAND_DISPLAY XAUTHORITY
    export DISPLAY="$xdisplay"
    ${GM_GDB:+gdb -batch -ex run -ex "thread apply 1 bt 40" --args} gnome-shell --x11 >"$log" 2>&1 &
    shell=$!
    trap 'kill $shell $fake_systemd 2>/dev/null; wait $shell 2>/dev/null || true; kill $xserver 2>/dev/null' EXIT INT TERM
else
    wl="unfold-global-menu-wl-$$"
    marker="$GM_NESTED_DIR/.started"
    touch "$marker"
    # headless: no window at all, for containers. GNOME 49 renamed --nested to --devkit.
    if [ "${GM_BACKEND:-wayland}" = headless ]; then
        mode="--headless --virtual-monitor 1280x800"
    elif [ "$(gnome-shell --version | sed 's/[^0-9]*\([0-9]*\).*/\1/')" -ge 49 ]; then
        mode=--devkit
    else
        mode=--nested
    fi
    # shellcheck disable=SC2086 # $mode is a list of flags
    MUTTER_DEBUG_DUMMY_MODE_SPECS=${MUTTER_DEBUG_DUMMY_MODE_SPECS:-1280x800} \
        ${GM_GDB:+gdb -batch -ex run -ex "thread apply 1 bt 40" --args} gnome-shell $mode --wayland --wayland-display="$wl" >"$log" 2>&1 &
    shell=$!
    trap 'kill $shell $fake_systemd 2>/dev/null; wait $shell 2>/dev/null || true' EXIT INT TERM
fi

for _ in $(seq 100); do
    gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
        --method org.freedesktop.DBus.Properties.Get org.gnome.Shell ShellVersion >/dev/null 2>&1 && break
    sleep 0.2
done
if [ "${GM_BACKEND:-wayland}" = x11 ]; then
    echo "x11 shell up: DISPLAY=$DISPLAY log=$log"
else
    display=$(sed -n 's/.*Using public X11 display \(:[0-9]*\).*/\1/p' "$log" | head -1)
    # Mutter writes its Xwayland cookie into a fresh file in the runtime dir.
    runtime=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
    xauth=$(find "$runtime" -maxdepth 1 -name '.mutter-Xwaylandauth.*' -newer "$marker" 2>/dev/null | head -1)
    echo "nested shell up: WAYLAND_DISPLAY=$wl DISPLAY=$display log=$log"
    export WAYLAND_DISPLAY="$wl" DISPLAY="$display" XAUTHORITY="$xauth"
fi
if [ $# -gt 0 ]; then
    "$@"
else
    wait $shell
fi
