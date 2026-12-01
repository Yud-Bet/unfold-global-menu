// SPDX-License-Identifier: GPL-2.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {parseSnapName, rewriteDesktopEntry} from '../src/snap.ts';

test('parseSnapName reads the snap from its app scope', () => {
    const cgroup = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/snap.dbeaver-ce.dbeaver-ce-4727a612-ee31-4b07-a79f-9ac4d44758db.scope\n';
    assert.equal(parseSnapName(cgroup), 'dbeaver-ce');
    assert.equal(parseSnapName('0::/user.slice/user-1000.slice/user@1000.service/app.slice/snap.code_insiders.code-1.scope'), 'code_insiders');
    assert.equal(parseSnapName('0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-gnome-org.gnome.Nautilus-1.scope'), null);
});

test('rewriteDesktopEntry launches through the module launcher and marks the entry', () => {
    const entry = [
        '[Desktop Entry]',
        'Name=dbeaver-ce',
        'Exec=env BAMF_DESKTOP_FILE_HINT=/var/lib/snapd/desktop/applications/dbeaver-ce_dbeaver-ce.desktop /snap/bin/dbeaver-ce %U',
        '',
        '[Desktop Action new]',
        'Exec=/snap/bin/dbeaver-ce --new',
        '',
    ].join('\n');
    assert.equal(rewriteDesktopEntry(entry, '/home/u/snap/dbeaver-ce/common/unfold-global-menu/launch', 'dbeaver-ce'), [
        '[Desktop Entry]',
        'X-UnfoldGlobalMenuModule=dbeaver-ce',
        'Name=dbeaver-ce',
        'Exec=env BAMF_DESKTOP_FILE_HINT=/var/lib/snapd/desktop/applications/dbeaver-ce_dbeaver-ce.desktop /home/u/snap/dbeaver-ce/common/unfold-global-menu/launch dbeaver-ce %U',
        '',
        '[Desktop Action new]',
        'Exec=/home/u/snap/dbeaver-ce/common/unfold-global-menu/launch dbeaver-ce --new',
        '',
    ].join('\n'));
});
