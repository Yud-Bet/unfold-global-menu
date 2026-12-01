#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Build the extension zip that extensions.gnome.org and `gnome-extensions install` take.
# Output: build/<uuid>.shell-extension.zip
set -eu
cd "$(dirname "$0")/.."
stage=build/stage
# Start from an empty build/, so a zip under an old uuid cannot linger beside the new one.
rm -rf build
mkdir -p "$stage"
cp -r dist/. metadata.json stylesheet.css ../LICENSE "$stage/"
# Type-only modules compile to a bare `export {};` that nothing imports at run time.
find "$stage" -name '*.js' | while read -r f; do
    grep -qv -e '^//' -e '^export {};$' "$f" || rm "$f"
done
extra=$(cd "$stage" && for f in *; do
    case $f in extension.js | prefs.js | metadata.json | stylesheet.css) ;; *) printf ' --extra-source=%s' "$f" ;; esac
done)
# shellcheck disable=SC2086 # $extra is a list of flags
(cd "$stage" && gnome-extensions pack --force --out-dir=.. $extra .)
rm -rf "$stage"
ls build/*.shell-extension.zip
