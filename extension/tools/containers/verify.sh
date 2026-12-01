#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Run tools/verify.py against another GNOME release, in a headless shell inside a container.
# Usage: tools/containers/verify.sh [TAG]   (default 25.10, GNOME 49)
#   TAG is an Ubuntu tag (24.10 for GNOME 47 up to 26.10 for 51) or a Fedora image (fedora:42).
# Report and screenshots land in verify-out/<tag>/ (pack.sh wipes build/).
set -eu
cd "$(dirname "$0")/../.."
tag=${1:-25.10}
case $tag in
    fedora:*) base=$tag dockerfile=Dockerfile.fedora ;;
    *) base=ubuntu:$tag dockerfile=Dockerfile ;;
esac
tag=$(echo "$tag" | tr : -)
image=unfold-gnome:$tag
docker build -q --build-arg BASE="$base" -f "tools/containers/$dockerfile" -t "$image" tools/containers >/dev/null
npm run build >/dev/null
out=verify-out/$tag
rm -rf "$out" && mkdir -p "$out"
# GNOME 49+ dies at startup without a system bus, so a bare dbus-daemon stands in for it.
# GM_ANY_VERSION (default true) loads the extension even when metadata.json does not list this release yet.
docker run --rm -v "$PWD":/ext -w /ext \
    -e GM_BACKEND=headless -e GM_ANY_VERSION="${GM_ANY_VERSION:-true}" -e GM_NESTED_DIR=/tmp/n -e XDG_RUNTIME_DIR=/tmp/rt \
    -e DBUS_SYSTEM_BUS_ADDRESS=unix:path=/tmp/sysbus "$image" sh -c '
        mkdir -m 700 -p /tmp/rt
        dbus-daemon --session --address=unix:path=/tmp/sysbus --fork >/dev/null
        gnome-shell --version
        sh tools/nested.sh /usr/bin/python3 tools/verify.py "/ext/$0" >"/ext/$0/report.log" 2>&1 || status=$?
        cp /tmp/n/shell.log "/ext/$0/shell.log"
        grep -E "JS ERROR|-ERROR \*\*" -A8 /tmp/n/shell.log || true
        grep -E "^(PASS|FAIL|SUMMARY)" "/ext/$0/report.log"
        exit "${status:-0}"' "$out"
