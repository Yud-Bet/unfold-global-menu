#!/bin/sh
# Copy the built extension into $XDG_DATA_HOME (default ~/.local/share). Does not enable it.
set -eu
cd "$(dirname "$0")/.."
uuid=$(sed -n 's/.*"uuid": *"\([^"]*\)".*/\1/p' metadata.json)
dest="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$uuid"
rm -rf "$dest"
mkdir -p "$dest"
cp -r dist/. "$dest/"
cp metadata.json stylesheet.css "$dest/"
echo "installed $uuid to $dest"
