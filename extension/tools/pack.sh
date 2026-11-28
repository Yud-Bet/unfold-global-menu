#!/bin/sh
# Build the extension zip that extensions.gnome.org and `gnome-extensions install` take.
# Output: build/<uuid>.shell-extension.zip
set -eu
cd "$(dirname "$0")/.."
stage=build/stage
rm -rf "$stage"
mkdir -p "$stage"
cp -r dist/. metadata.json stylesheet.css "$stage/"
extra=$(cd "$stage" && for f in *; do
    case $f in extension.js | prefs.js | metadata.json | stylesheet.css) ;; *) printf ' --extra-source=%s' "$f" ;; esac
done)
# shellcheck disable=SC2086 # $extra is a list of flags
(cd "$stage" && gnome-extensions pack --force --out-dir=.. $extra .)
rm -rf "$stage"
ls build/*.shell-extension.zip
