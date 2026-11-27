// Installed only into the nested test shell by tools/nested.sh.
export default class TestKit {
    enable() {
        global.context.unsafe_mode = true;
    }

    disable() {
        global.context.unsafe_mode = false;
    }
}
