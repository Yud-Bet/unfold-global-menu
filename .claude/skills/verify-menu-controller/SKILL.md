---
name: verify-menu-controller
description: Exhaustively check that the panel always shows the focused window's live, current menu, whatever order focus changes, window closes, menu lookups, registrar updates and disable happen in. Use when a change touches extension/src/controller.ts, focusTracker() or the registrar wiring in extension/src/extension.ts, the MenuSource/MenuHandle contract in extension/src/model.ts, or extension/tools/controller-check.ts itself.
---

# Verify the menu controller

`Controller` in `extension/src/controller.ts` decides what the panel shows. Menu lookups are async and can finish in any order, after focus moved on, after their window closed, or after the extension was disabled. A wrong order shows the wrong app's menu, a menu whose handle is already destroyed (frozen, deaf to `LayoutUpdated`), or leaks D-Bus subscriptions. The unit tests in `extension/test/controller.test.ts` cover a few orders. This check covers all of them.

## What is checked

`extension/tools/controller-check.ts` runs the **real** `Controller` (imported from `src/controller.ts`, not a copy) against a model of GNOME. It explores breadth-first every state reachable from two app windows A and B plus the desktop, and two menu sources tried in order (gmenu, then actions; dbusmenu, tried first in the extension, adds no outcome the first source here lacks). The events can come in any order:

- the focus moves to A, B or the desktop
- a panel menu grabs focus, so `focus_window` becomes null
- A or B closes
- any running lookup finishes with a menu, with nothing, or by throwing; a gmenu lookup can also finish with an empty menu, which `resolveFirst` holds while the next source runs
- an empty menu fills (LibreOffice fills its menu bar after the window maps)
- the registrar reports a new menu for A or B, which calls `controller.invalidate`
- the shown window sets `_GTK_UNIQUE_BUS_NAME`
- the extension is disabled (`controller.stop`), and lookups still running finish afterwards

Stale lookups of the same kind are merged in the state fingerprint: one can only end with its own result, and any empty menu it carries, destroyed. With that merge the state space is finite, so the run reaches **every reachable state** (about 49,000, 20 s), not a depth bound. The first output line says `every reachable state` when that is true.

After every event, once microtasks have drained, these must hold:

| Property | In plain words | Harm if broken |
| --- | --- | --- |
| P1 bar follows focus | The bar describes the window `focusTracker()` shows, and a shown menu belongs to that window. | The panel shows another app's menu, or none for the focused app. |
| P2 no closed window | The bar never shows a window that has closed. | The panel shows a dead app; clicks go nowhere. |
| P3 shown menu is live | A shown menu's handle is not destroyed. | The menu freezes and ignores app updates. |
| P4 destroyed once | No handle is destroyed twice. | Double `signal_unsubscribe` and similar teardown errors. |
| P5 no leak | A closed window holds no live handle, each window holds at most one, and none survive disable. An empty menu a running lookup chain holds is exempt: the chain destroys it when it ends. | D-Bus subscriptions leak for the life of the shell. |
| P6 registrar update shows | A shown menu was looked up after its window's last registrar update. | An app re-registers its menu and the panel keeps the old one. |
| P7 loading ends | The bar is never "loading" with no lookup running for that window. | The panel stays on the app name forever. |
| P9 filled menu shows | The bar never says "no menu" for a window whose empty menu has filled. | The app's menu stays hidden until the user refocuses the window. |
| P8 no wasted lookups | No source is asked about a window the bar has already moved away from. | Extra D-Bus round-trips on every fast focus change. |

## Run it

From `extension/` (Node with built-in TypeScript type stripping, the same Node `npm test` uses; no build step):

```bash
npm run check:controller
```

Exit 0 and `All properties hold.` is a pass. On a failure it prints, for each property, the shortest order of events that breaks it, numbered, in the terms above.

To show that the check still fails on broken code, run this after any change to the check or to `controller.ts`. It takes about 40 s:

```bash
npm run check:controller-mutants
```

It writes 14 broken copies of `controller.ts` (a removed `isCurrent()` guard, a missing `destroy`, the F1 fix undone, and so on) and requires the check to report the named property for each. `MISSED` means the check lost its teeth. `its text is no longer in src/controller.ts` means a mutant's `find` text no longer matches the code; rewrite that mutant against the new code so it breaks the same guard.

## Fixed finding F1: registrar update during a panel-menu grab

The first run of this check found this break in commit fb8bb67:

1. Window A is focused and its dbusmenu lookup returns a menu.
2. The user opens a panel menu. On X11 its modal grab sets `focus_window` to null, which `focusTracker()` reports as `shell`.
3. The registrar reports a new menu for A.

`invalidate` destroyed A's cached handle and called `refresh()`. `refresh()` returns early on `shell` focus, so the bar kept the destroyed handle (P3). The `notify::focus-window` filter ignores focus that returns to the shown window, so the frozen menu stayed until the user focused another window. `invalidate` now looks up the bar's window again even under shell focus. The mutant `a registrar update during a panel-menu grab leaves the bar as is (finding F1)` and the unit test `invalidate re-resolves the shown window while a panel menu holds focus` guard the fix. Looking the window up again replaces the menu buttons, so the open panel menu closes. The menu it showed was already dead.

If you find a new break and the user decides to accept it for now, gate it in `World.events()` (off by default, named on every run) and write it up here the way F1 was, until it is fixed.

## Coverage and sync

Last confirmed that the check describes the code at commit **cb834e8a53ecf6daac9c6db75595663b0ee5fbf4**.

| Code | How the check covers it |
| --- | --- |
| `extension/src/controller.ts`: `resolveFirst`, `Controller.start`, `refresh`, `invalidate`, `#show`, `#adopt`, `#dropEmpty`, `stop`, `#evict`, `#set` | Run as is, imported. |
| `extension/src/extension.ts`: `focusTracker()` (the `shell` rule, `show()`, `track()`, the two `unmanaged` handlers and their connect order, the `notify::focus-window` filter, the bus-name notify, both disconnect functions) | **Modeled** by hand in `World` (`#tracker`, `#show`, `#notifyFocus`, the `close` and `busname` cases). |
| `extension/src/extension.ts`: `enable()` source order and `registrar.onChanged(xid => controller.invalidate(win => win.xid === xid))` | Modeled: `SOURCE_NAMES` and the `registrar` case. |
| `extension/src/model.ts`: `MenuSource`, `MenuHandle`, `BarState`, `WindowInfo` | Types the harness builds on. |

To see whether a change needs another look:

```bash
git diff cb834e8a53ecf6daac9c6db75595663b0ee5fbf4 -- extension/src/controller.ts extension/src/extension.ts extension/src/model.ts
```

- **Only `controller.ts` changed.** Run the check and the mutants. The check follows the code by itself. Update a mutant if its text moved.
- **`focusTracker()`, the registrar wiring or the source order changed.** The model is now out of date. Change the matching part of `World` first, then run the check. A model that no longer matches the code can pass while the code is broken.
- **`model.ts` changed.** Update the fake handles and `#info()` so they still satisfy the types. A new `BarState` kind needs a line in `#describeState` and a decision in `violations()`.

Move the sync commit forward only after you have read the changed covered code, confirmed that the table and the model match it at the new commit, and seen both commands give their expected results.

## Real bug or modeling error?

Replay the printed steps against the code before you trust them:

- Walk them through `refresh()` / `invalidate()` / `resolveFirst()` and `focusTracker()`. If the real `focusTracker()` could never produce that order (for example, it filters a notify that the model lets through), the **model** is wrong. Fix `World`, not the property.
- If the order is possible and the code really ends in the reported state, it is a **real bug**. Report it with the steps. Do not weaken a property, or remove an event, to get a pass.
- Harness pitfalls seen while building the check: a lookup started in the same step as a registrar update counts as fresh (it begins after the invalidate), and a later source's lookup inherits the generation of the chain it continues. The harness cannot see `Controller.#generation`, so `World` infers each bump from the states the Controller renders: `loading`, `empty`, or a menu it already held mean a bump, and `none`, a menu created in this step, or a menu that filled in this step mean a lookup completed or an empty menu filled. If a change makes the Controller bump the generation without rendering such a state, or render one without bumping, update that rule in the `World` constructor. Freshness and generation bookkeeping bugs show up as P6 or P8 on traces that look correct when read through the code.

## Not covered

- Two windows and two sources. Three of either add no new kind of order to this code, but that is an argument, not a check.
- Dialogs: `appWindow()` maps a dialog to its root window. The model focuses root windows directly.
- Whether the sources themselves behave: `resolve` never throwing, a handle's own `fetch` or `onChanged` races, and `MenuBar.render`. Lookups are opaque promises here.
- The real ordering of GNOME signals. The model assumes Mutter moves focus off a closing window before it emits `unmanaged`, and that handlers run in connect order. The other order (focus moves first, as its own event) is also explored.
- `handle.onChanged` re-renders, and Wayland, where a grab does not clear `focus_window`. Wayland is a subset of the X11 orders checked here.
