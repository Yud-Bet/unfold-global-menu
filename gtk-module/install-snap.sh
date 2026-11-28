#!/bin/sh
# Load the module into a strictly confined snap app (e.g. dbeaver-ce).
#   install-snap.sh SNAP        copy the module into ~/snap/SNAP/common/global-menu (the only
#                               home path a strict snap may map code from) and override the
#                               snap's .desktop entries so launchers start it with GTK_MODULES.
#   install-snap.sh --remove SNAP
set -eu
cd "$(dirname "$0")"
apps="${XDG_DATA_HOME:-$HOME/.local/share}/applications"

if [ "$1" = --remove ]; then
    snap=$2
    rm -rf "$HOME/snap/$snap/common/global-menu"
    grep -l "^X-GlobalMenuModule=$snap\$" "$apps"/*.desktop 2>/dev/null | xargs -r rm -f
    echo "removed global menu module from $snap"
    exit 0
fi

snap=$1
dir="$HOME/snap/$snap/common/global-menu"
make -s
mkdir -p "$dir" "$apps"
# Replace by rename: a running app keeps its mapping of the old file instead of crashing.
cp libglobal-menu-gtk-module.so "$dir/.libglobal-menu-gtk-module.so.new"
mv -f "$dir/.libglobal-menu-gtk-module.so.new" "$dir/libglobal-menu-gtk-module.so"
cat >"$dir/launch" <<EOF
#!/bin/sh
GTK_MODULES="$dir/libglobal-menu-gtk-module.so\${GTK_MODULES:+:\$GTK_MODULES}" exec /snap/bin/"\$@"
EOF
chmod +x "$dir/launch"

# Same desktop id as snapd's entry, so it takes its place in the dock and app grid.
for entry in /var/lib/snapd/desktop/applications/"${snap}"_*.desktop; do
    sed -e "s|^Exec=/snap/bin/|Exec=$dir/launch |" "$entry" >"$apps/$(basename "$entry")"
    echo "X-GlobalMenuModule=$snap" >>"$apps/$(basename "$entry")"
done
echo "installed global menu module for $snap; relaunch it from the app grid or dock"
