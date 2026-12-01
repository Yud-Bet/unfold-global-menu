// SPDX-License-Identifier: GPL-2.0-or-later
// GTK3 module: export every window's GtkMenuBar as com.canonical.dbusmenu.
//
// For GTK apps that build a plain GtkMenuBar (SWT apps such as DBeaver and Eclipse),
// including strictly confined snaps. A strict snap's AppArmor profile lets an
// unconfined peer call com.canonical.dbusmenu only at /MenuBar or
// /com/canonical/menu/<HEX>, and lets the app call neither org.gtk.Menus nor the
// AppMenu registrar. So the menu goes at /com/canonical/menu/<HEX> and the window
// advertises our unique bus name, which Mutter exposes; the shell finds the menu from the
// window alone. On X11 HEX is the XID and the name goes in _GTK_UNIQUE_BUS_NAME. On
// Wayland HEX is a counter, and gtk_shell1's D-Bus properties carry the name with the
// path as the menu bar path.
//
// Load with GTK_MODULES=/abs/path/libunfold-global-menu-gtk-module.so (an absolute path
// works inside a snap; put the file under ~/snap/<name>/ where the snap may map it).

#include <gtk/gtk.h>
#include <gdk/gdkx.h>
#include <gdk/gdkwayland.h>

#define IFACE "com.canonical.dbusmenu"
#define LAYOUT_DEBOUNCE_MS 30

static const char INTROSPECTION[] =
    "<node><interface name='" IFACE "'>"
    "<property name='Version' type='u' access='read'/>"
    "<property name='TextDirection' type='s' access='read'/>"
    "<property name='Status' type='s' access='read'/>"
    "<property name='IconThemePath' type='as' access='read'/>"
    "<method name='GetLayout'><arg type='i' direction='in'/><arg type='i' direction='in'/>"
    "  <arg type='as' direction='in'/><arg type='u' direction='out'/><arg type='(ia{sv}av)' direction='out'/></method>"
    "<method name='GetGroupProperties'><arg type='ai' direction='in'/><arg type='as' direction='in'/>"
    "  <arg type='a(ia{sv})' direction='out'/></method>"
    "<method name='GetProperty'><arg type='i' direction='in'/><arg type='s' direction='in'/>"
    "  <arg type='v' direction='out'/></method>"
    "<method name='Event'><arg type='i' direction='in'/><arg type='s' direction='in'/>"
    "  <arg type='v' direction='in'/><arg type='u' direction='in'/></method>"
    "<method name='EventGroup'><arg type='a(isvu)' direction='in'/><arg type='ai' direction='out'/></method>"
    "<method name='AboutToShow'><arg type='i' direction='in'/><arg type='b' direction='out'/></method>"
    "<method name='AboutToShowGroup'><arg type='ai' direction='in'/><arg type='ai' direction='out'/>"
    "  <arg type='ai' direction='out'/></method>"
    "<signal name='LayoutUpdated'><arg type='u'/><arg type='i'/></signal>"
    "<signal name='ItemsPropertiesUpdated'><arg type='a(ia{sv})'/><arg type='a(ias)'/></signal>"
    "</interface></node>";

// One exported menu bar. Item ids are stable per widget; 0 is the menu bar itself.
typedef struct {
    GtkWidget *menubar;  // NULL once the window lost its menu bar: the export stays, empty
    GtkWidget *toplevel;
    char *path;
    guint registration;
    guint revision;
    guint layout_timeout;
    int next_id;
    GHashTable *items;   // id -> GtkMenuItem*, not owned
    GHashTable *watched; // GObject* we hold signal handlers and a weak ref on
    GPtrArray *shown;    // GtkMenu* we showed for AboutToShow, hidden on "closed"
    gboolean read;       // a client has fetched the layout: something shows this menu
    gboolean advertised; // the window names our export (see advertise())
} Export;

static GDBusConnection *bus;
static GDBusInterfaceInfo *iface_info;
static GQuark export_quark; // on the menu bar and its toplevel: Export*
static GQuark id_quark;     // on each item: its id
static GList *exports;
static gboolean registrar_up; // a global menu (our shell extension) is running

static void schedule_layout(Export *e);

// ---- Collapsing the in-window menu bar ------------------------------------
//
// Once a global menu shows it, the window's own menu bar asks for no space.
// It stays mapped, so its items' accelerators keep working (GTK only fires a
// menu item's accelerator while its menu bar is viewable). It comes back as
// soon as the registrar goes away, e.g. when the shell extension is disabled.

static void (*menubar_preferred_width)(GtkWidget *, gint *, gint *);
static void (*menubar_preferred_height)(GtkWidget *, gint *, gint *);
static void (*menubar_preferred_width_for_height)(GtkWidget *, gint, gint *, gint *);
static void (*menubar_preferred_height_for_width)(GtkWidget *, gint, gint *, gint *);

static gboolean collapsed(GtkWidget *menubar) {
    Export *e = g_object_get_qdata(G_OBJECT(menubar), export_quark);
    return e && e->menubar == menubar && e->read && registrar_up;
}

static void collapsed_width(GtkWidget *w, gint *min, gint *nat) {
    if (collapsed(w))
        *min = *nat = 0;
    else
        menubar_preferred_width(w, min, nat);
}

static void collapsed_height(GtkWidget *w, gint *min, gint *nat) {
    if (collapsed(w))
        *min = *nat = 0;
    else
        menubar_preferred_height(w, min, nat);
}

static void collapsed_width_for_height(GtkWidget *w, gint height, gint *min, gint *nat) {
    if (collapsed(w))
        *min = *nat = 0;
    else
        menubar_preferred_width_for_height(w, height, min, nat);
}

static void collapsed_height_for_width(GtkWidget *w, gint width, gint *min, gint *nat) {
    if (collapsed(w))
        *min = *nat = 0;
    else
        menubar_preferred_height_for_width(w, width, min, nat);
}

static void (*menubar_size_allocate)(GtkWidget *, GtkAllocation *);

// Collapsed, the bar keeps its (1px) allocation to itself and its items go child-invisible,
// so GTK neither squeezes them into it nor draws them.
static void collapsed_allocate(GtkWidget *w, GtkAllocation *allocation) {
    gboolean hide = collapsed(w);
    GList *items = gtk_container_get_children(GTK_CONTAINER(w));
    for (GList *l = items; l; l = l->next) {
        if (gtk_widget_get_child_visible(l->data) == hide)
            gtk_widget_set_child_visible(l->data, !hide);
    }
    g_list_free(items);
    if (!hide) {
        menubar_size_allocate(w, allocation);
        return;
    }
    gtk_widget_set_allocation(w, allocation);
    if (gtk_widget_get_has_window(w) && gtk_widget_get_realized(w))
        gdk_window_move_resize(gtk_widget_get_window(w), allocation->x, allocation->y,
            allocation->width, allocation->height);
}

static void hook_menubar_size(void) {
    GtkWidgetClass *klass = g_type_class_ref(GTK_TYPE_MENU_BAR);
    menubar_size_allocate = klass->size_allocate;
    klass->size_allocate = collapsed_allocate;
    menubar_preferred_width = klass->get_preferred_width;
    menubar_preferred_height = klass->get_preferred_height;
    menubar_preferred_width_for_height = klass->get_preferred_width_for_height;
    menubar_preferred_height_for_width = klass->get_preferred_height_for_width;
    klass->get_preferred_width = collapsed_width;
    klass->get_preferred_height = collapsed_height;
    klass->get_preferred_width_for_height = collapsed_width_for_height;
    klass->get_preferred_height_for_width = collapsed_height_for_width;
}

static void resize_all(void) {
    for (GList *l = exports; l; l = l->next) {
        Export *e = l->data;
        if (e->menubar)
            gtk_widget_queue_resize(e->menubar);
    }
}

static void registrar_appeared(GDBusConnection *c, const char *name, const char *owner, gpointer data) {
    registrar_up = TRUE;
    resize_all();
}

static void registrar_vanished(GDBusConnection *c, const char *name, gpointer data) {
    registrar_up = FALSE;
    resize_all();
}

// ---- Widget watching ------------------------------------------------------

static void forget(gpointer data, GObject *gone) {
    Export *e = data;
    g_hash_table_remove(e->watched, gone);
    int id = GPOINTER_TO_INT(g_object_get_qdata(gone, id_quark));
    if (id)
        g_hash_table_remove(e->items, GINT_TO_POINTER(id));
    g_ptr_array_remove(e->shown, gone);
}

static void maybe_advertise(Export *e);

static void on_change(Export *e) {
    maybe_advertise(e);
    schedule_layout(e);
}

static void watch(Export *e, gpointer object, const char *const signals[]) {
    if (g_hash_table_contains(e->watched, object))
        return;
    g_hash_table_add(e->watched, object);
    g_object_weak_ref(object, forget, e);
    for (int i = 0; signals[i]; i++)
        g_signal_connect_swapped(object, signals[i], G_CALLBACK(on_change), e);
}

static const char *const SHELL_SIGNALS[] = {"insert", "remove", NULL};
static const char *const ITEM_SIGNALS[] = {"notify::sensitive", "notify::visible", "notify::submenu", NULL};
static const char *const CHECK_SIGNALS[] = {"notify::sensitive", "notify::visible", "notify::submenu", "toggled", NULL};
static const char *const LABEL_SIGNALS[] = {"notify::label", NULL};

static int item_id(Export *e, GtkWidget *item) {
    int id = GPOINTER_TO_INT(g_object_get_qdata(G_OBJECT(item), id_quark));
    if (!id) {
        id = ++e->next_id;
        g_object_set_qdata(G_OBJECT(item), id_quark, GINT_TO_POINTER(id));
    }
    g_hash_table_insert(e->items, GINT_TO_POINTER(id), item);
    watch(e, item, GTK_IS_CHECK_MENU_ITEM(item) ? CHECK_SIGNALS : ITEM_SIGNALS);
    return id;
}

static GtkWidget *item_by_id(Export *e, int id) {
    return id == 0 ? e->menubar : g_hash_table_lookup(e->items, GINT_TO_POINTER(id));
}

// The menu an id opens: the menu bar for 0, else the item's submenu.
static GtkWidget *shell_of(Export *e, GtkWidget *widget) {
    return widget == e->menubar ? widget : gtk_menu_item_get_submenu(GTK_MENU_ITEM(widget));
}

// SWT and others pack an image and a GtkAccelLabel in a box, so search the item's children.
static GtkLabel *find_label(GtkWidget *widget) {
    if (GTK_IS_LABEL(widget))
        return GTK_LABEL(widget);
    if (!GTK_IS_CONTAINER(widget))
        return NULL;
    GList *children = gtk_container_get_children(GTK_CONTAINER(widget));
    GtkLabel *found = NULL;
    for (GList *l = children; l && !found; l = l->next)
        found = find_label(l->data);
    g_list_free(children);
    return found;
}

// ---- Properties -----------------------------------------------------------

// dbusmenu labels use GTK's mnemonic syntax, so escape underscores of a plain label.
static char *dbusmenu_label(GtkLabel *label) {
    const char *text = gtk_label_get_label(label);
    if (gtk_label_get_use_underline(label))
        return g_strdup(text);
    g_auto(GStrv) parts = g_strsplit(text, "_", -1);
    return g_strjoinv("__", parts);
}

static void add_shortcut(GVariantBuilder *props, GtkLabel *label) {
    if (!GTK_IS_ACCEL_LABEL(label))
        return;
    guint key = 0;
    GdkModifierType mods = 0;
    gtk_accel_label_get_accel(GTK_ACCEL_LABEL(label), &key, &mods);
    const char *name = key ? gdk_keyval_name(key) : NULL;
    if (!name)
        return;
    GVariantBuilder combo;
    g_variant_builder_init(&combo, G_VARIANT_TYPE("as"));
    if (mods & GDK_CONTROL_MASK)
        g_variant_builder_add(&combo, "s", "Control");
    if (mods & GDK_MOD1_MASK)
        g_variant_builder_add(&combo, "s", "Alt");
    if (mods & GDK_SHIFT_MASK)
        g_variant_builder_add(&combo, "s", "Shift");
    if (mods & (GDK_SUPER_MASK | GDK_MOD4_MASK))
        g_variant_builder_add(&combo, "s", "Super");
    g_variant_builder_add(&combo, "s", name);
    GVariant *combos[] = {g_variant_builder_end(&combo)};
    g_variant_builder_add(props, "{sv}", "shortcut", g_variant_new_array(G_VARIANT_TYPE("as"), combos, 1));
}

static GVariant *properties(Export *e, GtkWidget *widget) {
    GVariantBuilder props;
    g_variant_builder_init(&props, G_VARIANT_TYPE("a{sv}"));
    if (widget == e->menubar) {
        g_variant_builder_add(&props, "{sv}", "children-display", g_variant_new_string("submenu"));
        return g_variant_builder_end(&props);
    }
    if (!gtk_widget_get_visible(widget))
        g_variant_builder_add(&props, "{sv}", "visible", g_variant_new_boolean(FALSE));
    if (GTK_IS_SEPARATOR_MENU_ITEM(widget)) {
        g_variant_builder_add(&props, "{sv}", "type", g_variant_new_string("separator"));
        return g_variant_builder_end(&props);
    }
    if (!gtk_widget_get_sensitive(widget))
        g_variant_builder_add(&props, "{sv}", "enabled", g_variant_new_boolean(FALSE));
    GtkLabel *label = find_label(widget);
    if (label) {
        watch(e, label, LABEL_SIGNALS);
        g_variant_builder_add(&props, "{sv}", "label", g_variant_new_take_string(dbusmenu_label(label)));
        add_shortcut(&props, label);
    }
    if (GTK_IS_CHECK_MENU_ITEM(widget)) {
        GtkCheckMenuItem *check = GTK_CHECK_MENU_ITEM(widget);
        gboolean radio = GTK_IS_RADIO_MENU_ITEM(widget) || gtk_check_menu_item_get_draw_as_radio(check);
        g_variant_builder_add(&props, "{sv}", "toggle-type", g_variant_new_string(radio ? "radio" : "checkmark"));
        g_variant_builder_add(&props, "{sv}", "toggle-state", g_variant_new_int32(gtk_check_menu_item_get_active(check)));
    }
    if (gtk_menu_item_get_submenu(GTK_MENU_ITEM(widget)))
        g_variant_builder_add(&props, "{sv}", "children-display", g_variant_new_string("submenu"));
    return g_variant_builder_end(&props);
}

// ---- Layout ---------------------------------------------------------------

static GVariant *layout(Export *e, GtkWidget *widget, int id, int depth) {
    GVariantBuilder children;
    g_variant_builder_init(&children, G_VARIANT_TYPE("av"));
    GtkWidget *shell = shell_of(e, widget);
    if (shell && depth != 0) {
        watch(e, shell, SHELL_SIGNALS);
        GList *kids = gtk_container_get_children(GTK_CONTAINER(shell));
        for (GList *l = kids; l; l = l->next) {
            GtkWidget *child = l->data;
            if (!GTK_IS_MENU_ITEM(child))
                continue;
            g_variant_builder_add(&children, "v", layout(e, child, item_id(e, child), depth < 0 ? depth : depth - 1));
        }
        g_list_free(kids);
    }
    return g_variant_new("(i@a{sv}av)", id, properties(e, widget), &children);
}

static gboolean emit_layout_updated(gpointer data) {
    Export *e = data;
    e->layout_timeout = 0;
    e->revision++;
    g_dbus_connection_emit_signal(bus, NULL, e->path, IFACE, "LayoutUpdated",
        g_variant_new("(ui)", e->revision, 0), NULL);
    return G_SOURCE_REMOVE;
}

static void schedule_layout(Export *e) {
    if (!e->layout_timeout)
        e->layout_timeout = g_timeout_add(LAYOUT_DEBOUNCE_MS, emit_layout_updated, e);
}

// ---- Events ---------------------------------------------------------------

static gboolean activate_later(gpointer item) {
    gtk_menu_item_activate(GTK_MENU_ITEM(item));
    return G_SOURCE_REMOVE;
}

// Toolkits like SWT fill and update a menu from its GtkWidget::show handler, so
// AboutToShow shows the (never mapped) GtkMenu, and "closed" hides it again.
static gboolean show_menu(Export *e, int id) {
    GtkWidget *widget = item_by_id(e, id);
    GtkWidget *menu = widget && widget != e->menubar ? gtk_menu_item_get_submenu(GTK_MENU_ITEM(widget)) : NULL;
    if (menu && !gtk_widget_get_visible(menu)) {
        gtk_widget_show(menu);
        watch(e, menu, SHELL_SIGNALS);
        g_ptr_array_add(e->shown, menu);
    }
    return e->layout_timeout != 0;
}

static void hide_shown(Export *e) {
    while (e->shown->len > 0) {
        GtkWidget *menu = g_ptr_array_steal_index(e->shown, e->shown->len - 1);
        if (!gtk_widget_get_mapped(menu)) // the app opened it itself meanwhile: leave it
            gtk_widget_hide(menu);
    }
}

static void handle_event(Export *e, int id, const char *event) {
    GtkWidget *widget = item_by_id(e, id);
    if (!widget)
        return;
    if (g_str_equal(event, "clicked") && widget != e->menubar)
        g_idle_add_full(G_PRIORITY_DEFAULT_IDLE, activate_later, g_object_ref(widget), g_object_unref);
    else if (g_str_equal(event, "opened"))
        show_menu(e, id);
    else if (g_str_equal(event, "closed"))
        hide_shown(e);
}

// ---- D-Bus ----------------------------------------------------------------

static void method_call(GDBusConnection *connection, const char *sender, const char *path, const char *iface,
                        const char *method, GVariant *params, GDBusMethodInvocation *invocation, gpointer data) {
    Export *e = data;
    if (g_str_equal(method, "GetLayout")) {
        int parent, depth;
        g_variant_get(params, "(ii^a&s)", &parent, &depth, NULL);
        GtkWidget *widget = item_by_id(e, parent);
        if (!widget && parent == 0) { // no menu bar: an empty root
            g_dbus_method_invocation_return_value(invocation, g_variant_new("(u(ia{sv}av))", e->revision, 0, NULL, NULL));
            return;
        }
        if (!widget) {
            g_dbus_method_invocation_return_error(invocation, G_DBUS_ERROR, G_DBUS_ERROR_INVALID_ARGS, "no item %d", parent);
            return;
        }
        g_dbus_method_invocation_return_value(invocation,
            g_variant_new("(u@(ia{sv}av))", e->revision, layout(e, widget, parent, depth)));
        if (!e->read) {
            e->read = TRUE;
            gtk_widget_queue_resize(e->menubar);
        }
    } else if (g_str_equal(method, "GetGroupProperties")) {
        GVariantIter *ids;
        int id;
        GVariantBuilder out;
        g_variant_builder_init(&out, G_VARIANT_TYPE("a(ia{sv})"));
        g_variant_get(params, "(ai^a&s)", &ids, NULL);
        while (g_variant_iter_loop(ids, "i", &id)) {
            GtkWidget *widget = item_by_id(e, id);
            if (widget)
                g_variant_builder_add(&out, "(i@a{sv})", id, properties(e, widget));
        }
        g_variant_iter_free(ids);
        g_dbus_method_invocation_return_value(invocation, g_variant_new("(a(ia{sv}))", &out));
    } else if (g_str_equal(method, "GetProperty")) {
        int id;
        const char *name;
        g_variant_get(params, "(i&s)", &id, &name);
        GtkWidget *widget = item_by_id(e, id);
        g_autoptr(GVariant) props = widget ? g_variant_ref_sink(properties(e, widget)) : NULL;
        g_autoptr(GVariant) value = props ? g_variant_lookup_value(props, name, NULL) : NULL;
        if (value)
            g_dbus_method_invocation_return_value(invocation, g_variant_new("(v)", value));
        else
            g_dbus_method_invocation_return_error(invocation, G_DBUS_ERROR, G_DBUS_ERROR_INVALID_ARGS, "no property %s", name);
    } else if (g_str_equal(method, "Event")) {
        int id;
        const char *event;
        g_variant_get(params, "(i&svu)", &id, &event, NULL, NULL);
        handle_event(e, id, event);
        g_dbus_method_invocation_return_value(invocation, NULL);
    } else if (g_str_equal(method, "EventGroup")) {
        GVariantIter *events;
        int id;
        const char *event;
        g_variant_get(params, "(a(isvu))", &events);
        while (g_variant_iter_loop(events, "(i&svu)", &id, &event, NULL, NULL))
            handle_event(e, id, event);
        g_variant_iter_free(events);
        g_dbus_method_invocation_return_value(invocation, g_variant_new("(ai)", NULL));
    } else if (g_str_equal(method, "AboutToShow")) {
        int id;
        g_variant_get(params, "(i)", &id);
        g_dbus_method_invocation_return_value(invocation, g_variant_new("(b)", show_menu(e, id)));
    } else if (g_str_equal(method, "AboutToShowGroup")) {
        GVariantIter *ids;
        int id;
        GVariantBuilder updates;
        g_variant_builder_init(&updates, G_VARIANT_TYPE("ai"));
        g_variant_get(params, "(ai)", &ids);
        while (g_variant_iter_loop(ids, "i", &id)) {
            if (show_menu(e, id))
                g_variant_builder_add(&updates, "i", id);
        }
        g_variant_iter_free(ids);
        g_dbus_method_invocation_return_value(invocation, g_variant_new("(aiai)", &updates, NULL));
    } else {
        g_dbus_method_invocation_return_error(invocation, G_DBUS_ERROR, G_DBUS_ERROR_UNKNOWN_METHOD, "%s", method);
    }
}

static GVariant *get_property(GDBusConnection *connection, const char *sender, const char *path, const char *iface,
                              const char *name, GError **error, gpointer data) {
    if (g_str_equal(name, "Version"))
        return g_variant_new_uint32(3);
    if (g_str_equal(name, "TextDirection"))
        return g_variant_new_string(gtk_widget_get_default_direction() == GTK_TEXT_DIR_RTL ? "rtl" : "ltr");
    if (g_str_equal(name, "Status"))
        return g_variant_new_string("normal");
    return g_variant_new_strv(NULL, 0);
}

static const GDBusInterfaceVTable VTABLE = {method_call, get_property, NULL, {0}};

// ---- Export lifecycle -----------------------------------------------------

// Let go of the menu bar and every widget of it we showed, watched or numbered.
static void release_menubar(Export *e) {
    hide_shown(e);
    GHashTableIter iter;
    gpointer object;
    g_hash_table_iter_init(&iter, e->watched);
    while (g_hash_table_iter_next(&iter, &object, NULL)) {
        g_signal_handlers_disconnect_by_data(object, e);
        g_object_weak_unref(object, forget, e);
    }
    g_hash_table_remove_all(e->watched);
    g_hash_table_remove_all(e->items);
    if (e->menubar) {
        g_object_set_qdata(G_OBJECT(e->menubar), export_quark, NULL);
        g_signal_handlers_disconnect_by_data(e->menubar, e);
        e->menubar = NULL;
    }
}

static void unexport(Export *e) {
    exports = g_list_remove(exports, e);
    release_menubar(e);
    g_dbus_connection_unregister_object(bus, e->registration);
    if (e->layout_timeout)
        g_source_remove(e->layout_timeout);
    g_object_set_qdata(G_OBJECT(e->toplevel), export_quark, NULL);
    g_signal_handlers_disconnect_by_data(e->toplevel, e);
    g_hash_table_destroy(e->items);
    g_hash_table_destroy(e->watched);
    g_ptr_array_free(e->shown, TRUE);
    g_free(e->path);
    g_free(e);
}

// X11: the window's XID, which the shell derives itself. Wayland has no XID, so any number
// unique on our connection; the window then advertises the path (see advertise()).
static char *menu_path(GdkWindow *window) {
    static unsigned next_wayland_id = 1;
    if (GDK_IS_X11_WINDOW(window))
        return g_strdup_printf("/com/canonical/menu/%lX", (unsigned long)gdk_x11_window_get_xid(window));
    if (GDK_IS_WAYLAND_WINDOW(window))
        return g_strdup_printf("/com/canonical/menu/%X", next_wayland_id++);
    return NULL;
}

// Name our connection on the window, which Mutter exposes to the shell. On Wayland that goes
// through gtk_shell1, with our path as the menu bar path. gtk_shell1 sets all six properties at
// once, so repeat what GtkApplication set for its windows, or the shell loses the window's app.
static void advertise(GtkWidget *toplevel, GdkWindow *window, const char *path) {
    const char *name = g_dbus_connection_get_unique_name(bus);
    if (GDK_IS_X11_WINDOW(window)) {
        gdk_property_change(window, gdk_atom_intern_static_string("_GTK_UNIQUE_BUS_NAME"),
            gdk_atom_intern_static_string("UTF8_STRING"), 8, GDK_PROP_MODE_REPLACE, (const guchar *)name, strlen(name));
        return;
    }
    GtkApplication *app = gtk_window_get_application(GTK_WINDOW(toplevel));
    const char *app_path = app && g_application_get_dbus_connection(G_APPLICATION(app)) == bus
        ? g_application_get_dbus_object_path(G_APPLICATION(app)) : NULL;
    if (!app_path) {
        gdk_wayland_window_set_dbus_properties_libgtk_only(window, NULL, NULL, path, NULL, NULL, name);
        return;
    }
    g_autofree char *app_menu = gtk_application_get_app_menu(app) ? g_strconcat(app_path, "/menus/appmenu", NULL) : NULL;
    g_autofree char *window_path = GTK_IS_APPLICATION_WINDOW(toplevel)
        ? g_strdup_printf("%s/window/%u", app_path, gtk_application_window_get_id(GTK_APPLICATION_WINDOW(toplevel)))
        : NULL;
    gdk_wayland_window_set_dbus_properties_libgtk_only(window, g_application_get_application_id(G_APPLICATION(app)),
        app_menu, path, window_path, app_path, name);
}

// Whether the menu bar has an item we should export. A menu bar built from a GMenuModel
// (GtkModelMenuItem children) belongs to an app that exports that model itself over
// org.gtk.Menus: GtkApplication does, and LibreOffice does and then replaces the bar. Leave
// those to the app, except in a snap, whose confinement keeps the shell off org.gtk.Menus.
static gboolean has_items(GtkWidget *menubar) {
    static int in_snap = -1;
    if (in_snap < 0)
        in_snap = g_getenv("SNAP") != NULL;
    GList *kids = gtk_container_get_children(GTK_CONTAINER(menubar));
    gboolean any = FALSE;
    for (GList *l = kids; l && !any; l = l->next)
        any = GTK_IS_MENU_ITEM(l->data) && (in_snap || g_strcmp0(G_OBJECT_TYPE_NAME(l->data), "GtkModelMenuItem") != 0);
    g_list_free(kids);
    return any;
}

// Name our export on the window only once its menu bar has an item. SWT fills its menu bar after
// it maps, and the shell resolves the window again when the name appears. Wayland takes a window's
// D-Bus properties only once, so naming our export where the app exports its own would hide the
// app's menu.
static void maybe_advertise(Export *e) {
    if (e->advertised || !e->menubar || !gtk_widget_get_realized(e->toplevel) || !has_items(e->menubar))
        return;
    GdkWindow *window = gtk_widget_get_window(e->toplevel);
    if (!window)
        return;
    e->advertised = TRUE;
    advertise(e->toplevel, window, e->path);
}

// The menu bar went while its window stays. The window keeps naming our path (GTK sends a Wayland
// surface's D-Bus properties only once), so keep answering there, empty, until a menu bar maps again.
static void detach(Export *e) {
    if (!gtk_widget_get_realized(e->toplevel) || gtk_widget_in_destruction(e->toplevel)) {
        unexport(e);
        return;
    }
    release_menubar(e);
    e->read = FALSE; // a new menu bar shows in the window until the shell reads it, as on first export
    schedule_layout(e);
}

static void attach(Export *e, GtkWidget *menubar) {
    e->menubar = menubar;
    g_object_set_qdata(G_OBJECT(menubar), export_quark, e);
    g_signal_connect_swapped(menubar, "destroy", G_CALLBACK(detach), e);
    watch(e, menubar, SHELL_SIGNALS); // its first item may come after it maps
    maybe_advertise(e);
}

static void export_menubar(GtkWidget *menubar) {
    GtkWidget *toplevel = gtk_widget_get_toplevel(menubar);
    GdkWindow *window = gtk_widget_get_window(toplevel);
    if (!bus || !GTK_IS_WINDOW(toplevel) || !window)
        return;
    Export *existing = g_object_get_qdata(G_OBJECT(toplevel), export_quark);
    if (existing) {
        if (!existing->menubar) {
            attach(existing, menubar);
            schedule_layout(existing);
        }
        return;
    }
    g_autofree char *path = menu_path(window);
    if (!path)
        return;
    Export *e = g_new0(Export, 1);
    e->toplevel = toplevel;
    e->path = g_steal_pointer(&path);
    e->items = g_hash_table_new(NULL, NULL);
    e->watched = g_hash_table_new(NULL, NULL);
    e->shown = g_ptr_array_new();
    g_autoptr(GError) error = NULL;
    e->registration = g_dbus_connection_register_object(bus, e->path, iface_info, &VTABLE, e, NULL, &error);
    if (!e->registration) {
        g_warning("unfold-global-menu: cannot export %s: %s", e->path, error->message);
        g_hash_table_destroy(e->items);
        g_hash_table_destroy(e->watched);
        g_ptr_array_free(e->shown, TRUE);
        g_free(e->path);
        g_free(e);
        return;
    }
    exports = g_list_prepend(exports, e);
    g_object_set_qdata(G_OBJECT(toplevel), export_quark, e);
    g_signal_connect_swapped(toplevel, "unrealize", G_CALLBACK(unexport), e);
    attach(e, menubar);
}

static gboolean on_map(GSignalInvocationHint *hint, guint n_params, const GValue *params, gpointer data) {
    GtkWidget *widget = g_value_get_object(&params[0]);
    if (GTK_IS_MENU_BAR(widget) && !g_object_get_qdata(G_OBJECT(widget), export_quark))
        export_menubar(widget);
    return TRUE;
}

G_MODULE_EXPORT void gtk_module_init(gint *argc, gchar ***argv) {
    g_autoptr(GError) error = NULL;
    bus = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, &error);
    if (!bus) {
        g_warning("unfold-global-menu: no session bus: %s", error->message);
        return;
    }
    GDBusNodeInfo *node = g_dbus_node_info_new_for_xml(INTROSPECTION, NULL);
    iface_info = g_dbus_interface_info_ref(node->interfaces[0]);
    g_dbus_node_info_unref(node);
    export_quark = g_quark_from_static_string("unfold-global-menu-export");
    id_quark = g_quark_from_static_string("unfold-global-menu-id");
    hook_menubar_size(); // also registers GtkWidget's signals, which modules load before
    g_signal_add_emission_hook(g_signal_lookup("map", GTK_TYPE_WIDGET), 0, on_map, NULL, NULL);
    g_bus_watch_name_on_connection(bus, "com.canonical.AppMenu.Registrar", G_BUS_NAME_WATCHER_FLAGS_NONE,
        registrar_appeared, registrar_vanished, NULL, NULL);
}

// Keep the module loaded: it owns emission hooks and exported objects.
G_MODULE_EXPORT const gchar *g_module_check_init(GModule *module) {
    g_module_make_resident(module);
    return NULL;
}
