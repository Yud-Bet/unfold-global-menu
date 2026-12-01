# SPDX-License-Identifier: GPL-2.0-or-later
# Needs libgtk-3-dev. Links only libraries every GTK3 runtime ships, so the module
# also loads inside snaps and flatpaks whose runtime differs from the build host.
CFLAGS ?= -O2 -g -Wall -Wextra -Wno-unused-parameter
PKGS = gtk+-3.0 gdk-x11-3.0 gdk-wayland-3.0
LIB = libunfold-global-menu-gtk-module.so

prefix ?= /usr
libdir ?= $(shell pkg-config --variable=libdir gtk+-3.0)
moduledir = $(libdir)/gtk-3.0/modules
generatordir = $(prefix)/lib/systemd/user-environment-generators

VERSION ?= 0.1.0
ARCH = $(shell dpkg --print-architecture 2>/dev/null)
MAINTAINER ?= $(shell git config user.name) <$(shell git config user.email)>
DEB = unfold-global-menu-gtk-module_$(VERSION)_$(ARCH).deb

$(LIB): unfold-global-menu-module.c
	$(CC) $(CFLAGS) -fPIC -shared $(shell pkg-config --cflags $(PKGS)) -o $@ $< $(shell pkg-config --libs $(PKGS)) -Wl,--as-needed

# The generator puts the module in GTK_MODULES for every GTK3 app of the next session.
install: $(LIB)
	install -Dm644 $(LIB) $(DESTDIR)$(moduledir)/$(LIB)
	install -Dm755 unfold-global-menu-gtk-module.env $(DESTDIR)$(generatordir)/80-unfold-global-menu-gtk-module

uninstall:
	rm -f $(DESTDIR)$(moduledir)/$(LIB) $(DESTDIR)$(generatordir)/80-unfold-global-menu-gtk-module

deb: $(LIB)
	rm -rf build/deb
	$(MAKE) install DESTDIR=build/deb
	mkdir -p build/deb/DEBIAN
	mkdir -p build/deb/usr/share/doc/unfold-global-menu-gtk-module
	printf '%s\n' \
		'Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/' \
		'Upstream-Name: unfold-global-menu' \
		'' \
		'Files: *' \
		'Copyright: 2026 Huan Nguyen' \
		'License: GPL-2.0-or-later' \
		' On Debian systems, the complete text of the GNU General Public License' \
		' version 2 can be found in /usr/share/common-licenses/GPL-2.' \
		>build/deb/usr/share/doc/unfold-global-menu-gtk-module/copyright
	printf '%s\n' \
		'Package: unfold-global-menu-gtk-module' \
		'Version: $(VERSION)' \
		'Architecture: $(ARCH)' \
		'Maintainer: $(MAINTAINER)' \
		'Depends: libc6, libgtk-3-0 (>= 3.22)' \
		'Section: x11' \
		'Priority: optional' \
		'Description: GTK3 module exporting plain menu bars for the Unfold Global Menu extension' \
		' Exports the GtkMenuBar of GTK3 apps that build one themselves, such as' \
		' SWT apps (DBeaver, Eclipse), as com.canonical.dbusmenu so the Unfold Global Menu' \
		' GNOME Shell extension can show it in the top panel.' \
		>build/deb/DEBIAN/control
	dpkg-deb --root-owner-group --build build/deb $(DEB)

clean:
	rm -rf $(LIB) build *.deb

.PHONY: install uninstall deb clean
