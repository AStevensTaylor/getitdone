// Pictures of the screen, and photos from files. The desktop's portal takes the picture, on Wayland and X11 alike, as it
// works from inside a Flatpak too. Plain X11 window managers often have no portal for it, so there it's read directly.

#include "Screen.h"

#include <X11/Xlib.h>
#include <cairo-xlib.h>
#include <gdk-pixbuf/gdk-pixbuf.h>
#include <gdk/x11/gdkx.h>
#include <glib/gstdio.h>

#include <algorithm>
#include <cmath>
#include <functional>
#include <memory>
#include <vector>

namespace getitdone {

XdpPortal* portal() {
  static XdpPortal* instance = xdp_portal_initable_new(nullptr);
  return instance;
}

namespace {

std::string quoted(const std::string& text) {
  std::string out = "\"";
  for (const char c : text) {
    if (c == '"' || c == '\\') {
      out += '\\';
    }
    // File names can have these, and they'd break the JSON
    out += static_cast<unsigned char>(c) < 32 ? ' ' : c;
  }
  return out + "\"";
}

// Shrinks a picture and keeps it as a JPEG, without the details that photos carry. Says what's in it, for JavaScript.
std::string keep(GdkPixbuf* picture, const std::string& to, int longSide, const std::string& name, const std::string& type, std::string& error) {
  const int width = gdk_pixbuf_get_width(picture), height = gdk_pixbuf_get_height(picture);
  const double scale = std::min(1.0, static_cast<double>(longSide) / std::max(width, height));
  // JPEG has no transparency: it would come out black
  g_autoptr(GdkPixbuf) flat = gdk_pixbuf_composite_color_simple(
      picture, std::max(1, static_cast<int>(width * scale)), std::max(1, static_cast<int>(height * scale)), GDK_INTERP_BILINEAR, 255, 8, 0xffffff, 0xffffff);
  g_autofree char* folder = g_path_get_dirname(to.c_str());
  g_mkdir_with_parents(folder, 0700);
  g_autoptr(GError) failure = nullptr;
  if (flat == nullptr || !gdk_pixbuf_save(flat, to.c_str(), "jpeg", &failure, "quality", "88", nullptr)) {
    error = failure != nullptr ? failure->message : "The picture is too big.";
    return "";
  }
  g_chmod(to.c_str(), 0600);
  return "{\"width\":" + std::to_string(width) + ",\"height\":" + std::to_string(height) + ",\"name\":" + quoted(name) + ",\"type\":" + quoted(type) + "}";
}

std::string keepFile(const char* path, const std::string& to, int longSide, std::string& error, const std::function<GdkPixbuf*(GdkPixbuf*)>& cut = nullptr) {
  g_autoptr(GError) failure = nullptr;
  g_autoptr(GdkPixbuf) raw = gdk_pixbuf_new_from_file(path, &failure);
  if (raw == nullptr) {
    error = "That photo can't be opened. Try a JPEG or PNG.";
    return "";
  }
  // Phones store photos sideways, with a note saying so
  g_autoptr(GdkPixbuf) upright = gdk_pixbuf_apply_embedded_orientation(raw);
  g_autofree char* name = g_path_get_basename(path);
  g_autofree char* guess = g_content_type_guess(path, nullptr, 0, nullptr);
  g_autofree char* type = g_content_type_get_mime_type(guess);
  g_autoptr(GdkPixbuf) part = cut ? cut(upright) : GDK_PIXBUF(g_object_ref(upright));
  return keep(part, to, longSide, name, type != nullptr ? type : "", error);
}

// Hides the app's windows, so that they aren't in the picture, and shows them again when it's over.
class Aside {
 public:
  explicit Aside(GtkApplication* application) {
    for (GList* l = gtk_application_get_windows(application); l != nullptr; l = l->next) {
      if (gtk_widget_get_visible(GTK_WIDGET(l->data))) {
        windows_.push_back(GTK_WINDOW(g_object_ref(l->data)));
      }
    }
    for (GtkWindow* window : windows_) {
      gtk_widget_set_visible(GTK_WIDGET(window), FALSE);
    }
  }
  ~Aside() {
    for (GtkWindow* window : windows_) {
      gtk_window_present(window);
      g_object_unref(window);
    }
  }
  Aside(const Aside&) = delete;
  Aside& operator=(const Aside&) = delete;

 private:
  std::vector<GtkWindow*> windows_;
};

// The screen the app is on, and all of them together, as the desktop counts them.
struct Screens {
  GdkRectangle one{}, all{};

  explicit Screens(GtkWindow* window) {
    GdkSurface* surface = window != nullptr ? gtk_native_get_surface(GTK_NATIVE(window)) : nullptr;
    if (surface == nullptr) {
      return;
    }
    GdkDisplay* display = gdk_surface_get_display(surface);
    if (GdkMonitor* monitor = gdk_display_get_monitor_at_surface(display, surface)) {
      gdk_monitor_get_geometry(monitor, &one);
    }
    GListModel* monitors = gdk_display_get_monitors(display);
    for (guint i = 0; i < g_list_model_get_n_items(monitors); i++) {
      g_autoptr(GdkMonitor) monitor = GDK_MONITOR(g_list_model_get_item(monitors, i));
      GdkRectangle its;
      gdk_monitor_get_geometry(monitor, &its);
      if (i == 0) {
        all = its;
      } else {
        gdk_rectangle_union(&all, &its, &all);
      }
    }
  }

  // Cuts a picture of all of them down to the one, as it would be too small to read. Others stay as they are.
  GdkPixbuf* cut(GdkPixbuf* picture) const {
    const int width = gdk_pixbuf_get_width(picture), height = gdk_pixbuf_get_height(picture);
    if (one.width <= 0 || gdk_rectangle_equal(&one, &all)) {
      return GDK_PIXBUF(g_object_ref(picture));
    }
    const double scale = static_cast<double>(width) / all.width;
    if (std::abs(all.height * scale - height) > 2) {
      return GDK_PIXBUF(g_object_ref(picture));
    }
    const int x = std::clamp(static_cast<int>((one.x - all.x) * scale), 0, width - 1), y = std::clamp(static_cast<int>((one.y - all.y) * scale), 0, height - 1);
    return gdk_pixbuf_new_subpixbuf(picture, x, y, std::clamp(static_cast<int>(one.width * scale), 1, width - x), std::clamp(static_cast<int>(one.height * scale), 1, height - y));
  }
};

struct Capture {
  // Known only while the window shows, so before it's put aside
  Screens screens;
  std::unique_ptr<Aside> aside;
  bool interactive;
  std::string to;
  int longSide;
  Done done;

  void finish(const std::string& picture, const std::string& error) {
    aside.reset();
    done(picture, error);
    delete this;
  }
};

// The whole X11 desktop, straight from the root window.
void captureX11(Capture* c, const std::string& otherwise) {
  GdkDisplay* display = gdk_display_get_default();
  G_GNUC_BEGIN_IGNORE_DEPRECATIONS
  Display* x = GDK_IS_X11_DISPLAY(display) ? gdk_x11_display_get_xdisplay(display) : nullptr;
  G_GNUC_END_IGNORE_DEPRECATIONS
  if (x == nullptr || c->interactive) {
    return c->finish("", otherwise);
  }
  XWindowAttributes root;
  XGetWindowAttributes(x, DefaultRootWindow(x), &root);
  cairo_surface_t* screen = cairo_xlib_surface_create(x, DefaultRootWindow(x), root.visual, root.width, root.height);
  cairo_surface_t* copy = cairo_image_surface_create(CAIRO_FORMAT_RGB24, root.width, root.height);
  cairo_t* cr = cairo_create(copy);
  cairo_set_source_surface(cr, screen, 0, 0);
  cairo_paint(cr);
  const bool worked = cairo_status(cr) == CAIRO_STATUS_SUCCESS;
  cairo_destroy(cr);
  cairo_surface_flush(copy);
  // cairo's pixels are blue, green, red, nothing
  const int stride = cairo_image_surface_get_stride(copy);
  const unsigned char* from = cairo_image_surface_get_data(copy);
  g_autoptr(GdkPixbuf) picture = gdk_pixbuf_new(GDK_COLORSPACE_RGB, FALSE, 8, root.width, root.height);
  std::string error, kept;
  if (worked && picture != nullptr) {
    guchar* out = gdk_pixbuf_get_pixels(picture);
    const int outStride = gdk_pixbuf_get_rowstride(picture);
    for (int y = 0; y < root.height; y++) {
      for (int i = 0; i < root.width; i++) {
        const guint32 pixel = reinterpret_cast<const guint32*>(from + y * stride)[i];
        guchar* p = out + y * outStride + i * 3;
        p[0] = pixel >> 16;
        p[1] = pixel >> 8;
        p[2] = pixel;
      }
    }
    g_autoptr(GdkPixbuf) part = c->screens.cut(picture);
    kept = keep(part, c->to, c->longSide, "screenshot.png", "image/png", error);
  } else {
    error = "The screen can't be read.";
  }
  cairo_surface_destroy(copy);
  cairo_surface_destroy(screen);
  c->finish(kept, error);
}

void onShot(GObject* source, GAsyncResult* result, gpointer data) {
  auto* c = static_cast<Capture*>(data);
  g_autoptr(GError) failure = nullptr;
  g_autofree char* uri = xdp_portal_take_screenshot_finish(XDP_PORTAL(source), result, &failure);
  if (uri == nullptr) {
    if (g_error_matches(failure, G_IO_ERROR, G_IO_ERROR_CANCELLED)) {
      return c->finish("", "");
    }
    g_dbus_error_strip_remote_error(failure);
    return captureX11(c, std::string("Your desktop can't capture the screen for apps: ") + failure->message + ". Take a screenshot yourself, and choose it as a photo.");
  }
  g_autofree char* path = g_filename_from_uri(uri, nullptr, nullptr);
  std::string error;
  const std::string kept = path != nullptr ? keepFile(path, c->to, c->longSide, error, [c](GdkPixbuf* picture) { return c->interactive ? GDK_PIXBUF(g_object_ref(picture)) : c->screens.cut(picture); }) : "";
  // The portal leaves it among the person's pictures, where they didn't ask for it
  if (path != nullptr) {
    g_unlink(path);
  }
  c->finish(kept, error);
}

gboolean takeShot(gpointer data) {
  auto* c = static_cast<Capture*>(data);
  if (portal() == nullptr) {
    captureX11(c, "Your desktop has no portal, which apps need to capture the screen. Take a screenshot yourself, and choose it as a photo.");
  } else {
    xdp_portal_take_screenshot(portal(), nullptr, c->interactive ? XDP_SCREENSHOT_FLAG_INTERACTIVE : XDP_SCREENSHOT_FLAG_NONE, nullptr, onShot, c);
  }
  return G_SOURCE_REMOVE;
}

struct Pick {
  std::string to;
  int longSide;
  Done done;
};

void onPicked(GObject* source, GAsyncResult* result, gpointer data) {
  std::unique_ptr<Pick> p(static_cast<Pick*>(data));
  g_autoptr(GError) failure = nullptr;
  g_autoptr(GFile) file = gtk_file_dialog_open_finish(GTK_FILE_DIALOG(source), result, &failure);
  if (file == nullptr) {
    const bool closed = g_error_matches(failure, GTK_DIALOG_ERROR, GTK_DIALOG_ERROR_DISMISSED) || g_error_matches(failure, GTK_DIALOG_ERROR, GTK_DIALOG_ERROR_CANCELLED);
    return p->done("", closed ? "" : failure->message);
  }
  g_autofree char* path = g_file_get_path(file);
  std::string error = path == nullptr ? "That file isn't on this computer." : "";
  const std::string kept = path != nullptr ? keepFile(path, p->to, p->longSide, error) : "";
  p->done(kept, error);
}

} // namespace

void captureScreen(GtkApplication* application, bool interactive, const std::string& to, int longSide, Done done) {
  auto* c = new Capture{Screens(gtk_application_get_active_window(application)), std::make_unique<Aside>(application), interactive, to, longSide, std::move(done)};
  // Desktops fade windows out
  g_timeout_add(600, takeShot, c);
}

void pickPhoto(GtkApplication* application, const std::string& to, int longSide, Done done) {
  g_autoptr(GtkFileDialog) dialog = gtk_file_dialog_new();
  gtk_file_dialog_set_title(dialog, "Choose a photo");
  g_autoptr(GtkFileFilter) filter = gtk_file_filter_new();
  gtk_file_filter_set_name(filter, "Photos");
  gtk_file_filter_add_mime_type(filter, "image/*");
  gtk_file_dialog_set_default_filter(dialog, filter);
  gtk_file_dialog_open(dialog, gtk_application_get_active_window(application), nullptr, onPicked, new Pick{to, longSide, std::move(done)});
}

} // namespace getitdone
