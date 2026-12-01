#!/usr/bin/python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Screenshot the nested shell's host window: xwd, then XWD -> PNG with GdkPixbuf.

Usage (with DISPLAY set to the host X display): shot.py OUT.png [WIDTHxHEIGHT]
"""

import re
import struct
import subprocess
import sys

import gi

gi.require_version("GdkPixbuf", "2.0")
from gi.repository import GdkPixbuf, GLib  # noqa: E402


def nested_window(size):
    tree = subprocess.run(["xwininfo", "-root", "-tree"], capture_output=True, text=True, check=True).stdout
    for line in tree.splitlines():
        m = re.match(rf'\s*(0x[0-9a-f]+) "gnome-shell": \(\)\s+{size}\+', line)
        if m:
            return m.group(1)
    raise SystemExit(f"no nested gnome-shell window of size {size}")


def xwd_to_pixbuf(data):
    fields = struct.unpack(">25I", data[:100])
    header_size, _ver, _fmt, depth, width, height = fields[:6]
    byte_order, bits_per_pixel, bytes_per_line = fields[7], fields[11], fields[12]
    red_mask, green_mask, blue_mask = fields[15:18]
    ncolors = fields[19]
    if bits_per_pixel != 32 or depth < 24:
        raise SystemExit(f"unsupported xwd: depth {depth}, {bits_per_pixel} bpp")
    pixels = data[header_size + ncolors * 12:]
    endian = "<" if byte_order == 0 else ">"
    shift = {m: (m & -m).bit_length() - 1 for m in (red_mask, green_mask, blue_mask)}
    rgb = bytearray(width * height * 3)
    for y in range(height):
        row = struct.unpack_from(f"{endian}{width}I", pixels, y * bytes_per_line)
        out = y * width * 3
        for x, p in enumerate(row):
            rgb[out + 3 * x] = (p & red_mask) >> shift[red_mask]
            rgb[out + 3 * x + 1] = (p & green_mask) >> shift[green_mask]
            rgb[out + 3 * x + 2] = (p & blue_mask) >> shift[blue_mask]
    return GdkPixbuf.Pixbuf.new_from_bytes(GLib.Bytes.new(bytes(rgb)), GdkPixbuf.Colorspace.RGB, False, 8,
                                           width, height, width * 3)


def main():
    out = sys.argv[1]
    size = sys.argv[2] if len(sys.argv) > 2 else "1280x800"
    xid = nested_window(size)
    data = subprocess.run(["xwd", "-id", xid, "-silent"], capture_output=True, check=True).stdout
    xwd_to_pixbuf(data).savev(out, "png", [], [])
    print(f"window {xid} -> {out}")


if __name__ == "__main__":
    main()
