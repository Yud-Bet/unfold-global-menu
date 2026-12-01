// SPDX-License-Identifier: GPL-2.0-or-later
// Installed only into the nested test shell by tools/nested.sh.
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export default class TestKit {
    enable() {
        global.context.unsafe_mode = true;
        // The shell opens the Overview at startup, and its grab keeps Mutter from focusing a window
        // as it maps. Leave it, as the user would, so test windows take focus. GNOME 49 loads
        // extensions asynchronously, so this may run before or after startup completes.
        if (Main.layoutManager._startingUp) {
            const id = Main.layoutManager.connect('startup-complete', () => {
                Main.layoutManager.disconnect(id);
                Main.overview.hide();
            });
        } else {
            Main.overview.hide();
        }
    }

    disable() {
        global.context.unsafe_mode = false;
    }
}
