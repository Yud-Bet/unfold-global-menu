# Unfold Global Menu

A global menu bar for GNOME Shell 46 to 51 (Ubuntu 24.04 LTS to 26.10, Fedora 45). It shows the focused app's menus in the top panel, like the macOS menu bar. Click **File**, **Edit**, or any other top-level item in the panel to open that menu of the focused app.

The name comes from the feature most global menus lack. It unfolds the hamburger menu of GTK4 and libadwaita apps into the top panel as a real menu bar. It needs no separate registrar or daemon.

The extension reads menus from three sources. It tries them in this order and uses the first one that has a menu for the window.

| Source | Apps |
| --- | --- |
| dbusmenu | X11 apps such as Chrome, Electron apps, and Qt apps, which register through the AppMenu registrar. Also apps that load the GTK module from this repository. |
| GMenuModel over `org.gtk.Menus` | GTK apps that export their menu bar over D-Bus, including apps that load `appmenu-gtk-module` |
| Compiled actions | GTK apps with a hamburger menu. The extension reads the `<menu>` definitions compiled into the app and matches them to the actions the app exports. |

The extension owns `com.canonical.AppMenu.Registrar`, so you don't need a separate registrar service.

Some GTK3 apps build a plain `GtkMenuBar` and export nothing, for example SWT apps such as DBeaver and Eclipse. For these apps, install the optional GTK module in [gtk-module/](gtk-module/). The module exports the menu bar as dbusmenu. While the panel shows the app's menu, the module hides the menu bar inside the app window.

The extension supports GNOME Shell 46 to 51. Menus work best for X11 and Xwayland windows. Native Wayland windows get a menu from the two GTK sources and from the GTK module; apps that export dbusmenu themselves (Chrome, Electron, Qt) need to run under Xwayland.

## How it compares

Other GNOME global menu extensions, as their own READMEs and extensions.gnome.org listings described them in November 2026:

| | Unfold Global Menu | [Global Menu (Orbit)](https://github.com/Unmade760/orbit-global-menu) | [Global Menu for GNOME](https://github.com/ShiroOSL/global-menu-for-gnome) | [Fildem](https://github.com/gonzaarcr/fildem) |
| --- | --- | --- | --- | --- |
| GNOME Shell | 46 to 51 | 48 to 51 | 47 to 51 | Not stated |
| Extra install | None. An optional GTK module covers SWT apps. | Optional daemon, needed for menus that apps export | None | Required external program |
| Menus apps export (dbusmenu, GMenuModel) | Yes, with a built-in registrar | Yes, through the daemon | Not stated | Yes, through `appmenu-gtk-module` |
| GTK4 and libadwaita apps with only a hamburger menu | Real menus, read from the app's compiled menu definitions | Shortcut-based menu for 292 known apps | Fixed File, Edit, View, Go, Window, Help menus | Not stated |
| Other menus | None | Shortcut menus, then a generic window menu | Custom menus of shell commands or shortcuts | HUD search on Alt+Space (Xorg) |

All three cover GNOME 48 to 51. Pick this extension on GNOME 46, or if you want the real menus of libadwaita apps.

## Requirements

- GNOME Shell 46 to 51
- To build the extension: Node.js and npm
- To build the GTK module: a C compiler, `make`, `pkg-config`, and `libgtk-3-dev`. To build the `.deb` package, also `dpkg-deb`.
- For `probe/menu_probe.py`: Python 3 with PyGObject and AT-SPI

## Install

Run the commands from the repository root.

### Install the extension

1. Build and install the extension:

   ```bash
   cd extension && npm ci
   ```

   `npm ci` installs the build tools, compiles the extension, packs it into `extension/build/unfold-global-menu@yud-bet.shell-extension.zip`, and installs the zip with `gnome-extensions install`. The extension goes to `~/.local/share/gnome-shell/extensions/unfold-global-menu@yud-bet`, or to `$XDG_DATA_HOME/gnome-shell/extensions/unfold-global-menu@yud-bet` when `XDG_DATA_HOME` is set.

2. Restart GNOME Shell so that it finds the new extension. On Wayland, log out and log in again. On X11, press <kbd>Alt</kbd>+<kbd>F2</kbd>, type `r`, and press <kbd>Enter</kbd>.

3. Enable the extension:

   ```bash
   gnome-extensions enable unfold-global-menu@yud-bet
   ```

To install the extension on another computer, copy the zip there and install it:

```bash
gnome-extensions install unfold-global-menu@yud-bet.shell-extension.zip
```

Then restart GNOME Shell and enable the extension, as in steps 2 and 3.

To update, pull the new code, run `npm run install` in `extension/`, and restart GNOME Shell.

### Install the GTK module

This step is optional. Install the module for apps that draw a plain GTK menu bar, such as DBeaver and Eclipse.

On Debian and Ubuntu, build the `.deb` package and install it:

```bash
make -C gtk-module deb
```

```bash
sudo apt install ./gtk-module/unfold-global-menu-gtk-module_0.1.0_amd64.deb
```

On other distributions, build the module and install it:

```bash
make -C gtk-module
```

```bash
sudo make -C gtk-module install
```

Both ways install two files:

- `libunfold-global-menu-gtk-module.so` in GTK's modules folder, for example `/usr/lib/x86_64-linux-gnu/gtk-3.0/modules/`
- `/usr/lib/systemd/user-environment-generators/80-unfold-global-menu-gtk-module`, which adds `unfold-global-menu-gtk-module` to `GTK_MODULES` for your session

Log out and log in again. From then on, every GTK3 app that is not a snap loads the module. GTK2 apps and snaps skip the module and print a notice that they failed to load it.

### Show the menu of a snap app

A strictly confined snap can't load the module from the system folders, so it needs its own copy. The extension sets the copy up for you:

1. Install the GTK module.
2. Start the snap app, for example DBeaver from the `dbeaver-ce` snap. The panel shows only the app's name.
3. Click the app's name in the panel, then click **Show this app's menu in the top bar**.
4. Quit the app, then start it again from the dock or the app grid.

The extension copies the module to `~/snap/<snap>/common/unfold-global-menu/` and writes `.desktop` files to `~/.local/share/applications/`. These files replace the snap's own launchers, so an app started from the dock or the app grid loads the module through `GTK_MODULES`. When the GTK module package updates, the extension updates the copies the next time it starts.

To undo this, click the app's name in the panel, click **Stop showing this app's menu here**, and restart the app.

## Uninstall

### Uninstall the extension

```bash
gnome-extensions uninstall unfold-global-menu@yud-bet
```

This command disables the extension and deletes its folder.

### Uninstall the GTK module

First, for each snap app that shows its menu through the module, click **Stop showing this app's menu here** in the panel. Then remove the module.

If you installed the `.deb` package:

```bash
sudo apt remove unfold-global-menu-gtk-module
```

If you installed with `make`:

```bash
sudo make -C gtk-module uninstall
```

Log out and log in again so that the session's `GTK_MODULES` no longer names the module.

## Development

Run these commands in `extension/`.

| Command | What it does |
| --- | --- |
| `npm run build` | Compiles the TypeScript in `src/` to `dist/`. |
| `npm test` | Runs the unit tests in `test/`. |
| `npm run pack` | Builds the extension and packs it into `build/unfold-global-menu@yud-bet.shell-extension.zip`, the file to upload to extensions.gnome.org. |
| `npm run install` | Packs the extension and installs the zip with `gnome-extensions install`. It does not enable the extension. |
| `npm run nested` | Runs the extension in a nested GNOME Shell with its own session bus, dconf database, and extensions folder. |
| `npm run verify` | Starts test apps in the nested shell, reads the panel menu, and saves screenshots. The checks are in `tools/verify.py`. |
| `sh tools/containers/verify.sh 25.10` | Runs the same checks headless in a Docker container with another Ubuntu release's GNOME Shell. The tag picks the release, from `24.10` (GNOME 47) to `26.10` (GNOME 51). Output goes to `verify-out/<tag>/`. |
| `npm run check:dbusmenu` | Starts a fake dbusmenu app on a private bus and checks that the registrar and the dbusmenu source can read and click its menu. |
| `npm run check:gresource` | Checks that the menus the extension reads from app resources match what the `gresource` command reads, for every program in `/usr/bin` and `/usr/libexec` and every `.gresource` file in `/usr/share`. Needs the `gresource` command. |
| `npm run check:controller` | Runs the real menu controller through every order of focus changes, window closes, menu lookups, registrar updates and disable, and checks that the panel always shows the focused window's live, current menu. `npm run check:controller-mutants` checks that it catches broken variants. See `.claude/skills/verify-menu-controller/SKILL.md`. |

npm runs the `install` script on every `npm install` and `npm ci` in `extension/`. Adding a dependency therefore also builds the extension and installs it to your real extensions folder.

Run these commands in `gtk-module/`.

| Command | What it does |
| --- | --- |
| `make` | Builds `libunfold-global-menu-gtk-module.so`. |
| `make install` | Installs the module and the session environment generator. Set `DESTDIR` to install into a staging folder. |
| `make uninstall` | Removes the two installed files. |
| `make deb` | Builds `unfold-global-menu-gtk-module_<version>_<arch>.deb`. Set `VERSION` and `MAINTAINER` to override the defaults, which are `0.1.0` and your git user. |

### Debugging

When an app's menu does not appear, run the probe on X11. It reports which source can read the menu of each open window:

```bash
python3 probe/menu_probe.py --registrar 5
```

`--registrar 5` owns the registrar name for 5 seconds. Some apps export a dbusmenu only when a registrar exists.

The scripts in `extension/tools/` run one menu source outside GNOME Shell. Run `npm run build` first.

| Script | What it does |
| --- | --- |
| `gjs -m tools/gmenu-probe.js <bus> <path> [Menu/Item]` | Reads a window's GMenuModel export. Take `<bus>` and `<path>` from `xprop` (`_GTK_UNIQUE_BUS_NAME` and `_GTK_MENUBAR_OBJECT_PATH`). |
| `gjs -m tools/dbusmenu-probe.js <xid> [Menu/Item]` | Reads the dbusmenu that the GTK module exports for a window, the way the extension reads it from a snap. |
| `gjs -m tools/snapsetup-check.js <snap>` | Sets a snap up for the GTK module and removes the setup again. Run it with `HOME` and `XDG_DATA_HOME` set to an empty folder. |

Both probes print the menu tree. Pass a path such as `File/Open File...` to also click that item.

## License

GPL-2.0-or-later. See [LICENSE](LICENSE).
