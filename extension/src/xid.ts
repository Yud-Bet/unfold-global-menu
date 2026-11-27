// X11 window ids from Meta.Window.get_description(). Pure module.

// "0x4a00003 (Window tit)" -> 0x4a00003. Wayland descriptions ("W12") have none.
export function parseXid(description: string | null): number | null {
    const m = description?.match(/^0x([0-9a-f]+)/i);
    return m ? parseInt(m[1], 16) : null;
}
