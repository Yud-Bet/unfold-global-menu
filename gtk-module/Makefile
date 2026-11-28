# Needs libgtk-3-dev. Links only libraries every GTK3 runtime ships, so the module
# also loads inside snaps and flatpaks whose runtime differs from the build host.
CFLAGS ?= -O2 -g -Wall -Wextra -Wno-unused-parameter
PKGS = gtk+-3.0 gdk-x11-3.0

libglobal-menu-gtk-module.so: global-menu-module.c
	$(CC) $(CFLAGS) -fPIC -shared $(shell pkg-config --cflags $(PKGS)) -o $@ $< $(shell pkg-config --libs $(PKGS)) -Wl,--as-needed

clean:
	rm -f libglobal-menu-gtk-module.so

.PHONY: clean
