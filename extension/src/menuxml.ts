// SPDX-License-Identifier: GPL-2.0-or-later
// GtkBuilder <menu> definitions parsed from .ui XML. Pure module.

// An attribute as written in the .ui file. `type` is a GVariant type string when given.
export interface UiAttr {
    readonly type: string | null;
    readonly value: string;
}

// One GMenuModel item: attributes plus optional section/submenu links.
export interface UiItem {
    readonly attrs: Readonly<Record<string, UiAttr>>;
    readonly section: readonly UiItem[] | null;
    readonly submenu: readonly UiItem[] | null;
}

export interface UiMenu {
    readonly id: string | null;
    readonly items: readonly UiItem[];
}

interface Element {
    readonly name: string;
    readonly attrs: Readonly<Record<string, string>>;
    readonly children: (Element | string)[];
}

const ENTITIES: Readonly<Record<string, string>> = {lt: '<', gt: '>', amp: '&', quot: '"', apos: "'"};

function decode(text: string): string {
    return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, ref: string) => {
        if (ref[0] === '#') {
            const code = ref[1] === 'x' || ref[1] === 'X'
                ? parseInt(ref.slice(2), 16)
                : parseInt(ref.slice(1), 10);
            return String.fromCodePoint(code);
        }
        return ENTITIES[ref] ?? m;
    });
}

const TAG = /<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;
const ATTR = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

// Element tree of a well-formed XML document; null when it is not one.
export function parseXml(xml: string): Element | null {
    const root: Element = {name: '#document', attrs: {}, children: []};
    const stack: Element[] = [root];
    let i = 0;
    while (i < xml.length) {
        const lt = xml.indexOf('<', i);
        const textEnd = lt < 0 ? xml.length : lt;
        if (textEnd > i)
            stack[stack.length - 1].children.push(decode(xml.slice(i, textEnd)));
        if (lt < 0)
            break;
        if (xml.startsWith('<!--', lt)) {
            const end = xml.indexOf('-->', lt + 4);
            if (end < 0)
                return null;
            i = end + 3;
        } else if (xml.startsWith('<![CDATA[', lt)) {
            const end = xml.indexOf(']]>', lt + 9);
            if (end < 0)
                return null;
            stack[stack.length - 1].children.push(xml.slice(lt + 9, end));
            i = end + 3;
        } else if (xml.startsWith('<?', lt) || xml.startsWith('<!', lt)) {
            const end = xml.indexOf('>', lt);
            if (end < 0)
                return null;
            i = end + 1;
        } else {
            TAG.lastIndex = lt;
            const m = TAG.exec(xml);
            if (!m)
                return null;
            const [whole, closing, name, rawAttrs, selfClosing] = m;
            i = lt + whole.length;
            if (closing) {
                if (stack.length < 2 || stack[stack.length - 1].name !== name)
                    return null;
                stack.pop();
                continue;
            }
            const attrs: Record<string, string> = {};
            for (const a of rawAttrs.matchAll(ATTR))
                attrs[a[1]] = decode(a[2] ?? a[3]);
            const el: Element = {name, attrs, children: []};
            stack[stack.length - 1].children.push(el);
            if (!selfClosing)
                stack.push(el);
        }
    }
    return stack.length === 1 ? root : null;
}

function elements(el: Element): Element[] {
    return el.children.filter((c): c is Element => typeof c !== 'string');
}

function text(el: Element): string {
    return el.children.filter(c => typeof c === 'string').join('').trim();
}

// Children of <menu>, <section>, <submenu> or <link>: a list of items.
function itemsOf(container: Element): UiItem[] {
    const items: UiItem[] = [];
    for (const el of elements(container)) {
        if (el.name === 'item')
            items.push(itemOf(el));
        else if (el.name === 'section')
            items.push({attrs: attrsOf(el), section: itemsOf(el), submenu: null});
        else if (el.name === 'submenu')
            items.push({attrs: attrsOf(el), section: null, submenu: itemsOf(el)});
    }
    return items;
}

function attrsOf(el: Element): Record<string, UiAttr> {
    const attrs: Record<string, UiAttr> = {};
    for (const a of elements(el)) {
        if (a.name === 'attribute' && a.attrs.name)
            attrs[a.attrs.name] = {type: a.attrs.type ?? null, value: text(a)};
    }
    return attrs;
}

function itemOf(el: Element): UiItem {
    const links = elements(el).filter(l => l.name === 'link');
    const link = (name: string) => {
        const l = links.find(x => x.attrs.name === name);
        return l ? itemsOf(l) : null;
    };
    return {attrs: attrsOf(el), section: link('section'), submenu: link('submenu')};
}

function collectMenus(el: Element, out: UiMenu[]): void {
    for (const child of elements(el)) {
        if (child.name === 'menu')
            out.push({id: child.attrs.id ?? null, items: itemsOf(child)});
        else
            collectMenus(child, out);
    }
}

// Every <menu> in a .ui document, in document order. Malformed XML yields none.
export function parseMenus(xml: string): UiMenu[] {
    const root = parseXml(xml);
    const menus: UiMenu[] = [];
    if (root)
        collectMenus(root, menus);
    return menus;
}
