#include "HostModule.h"

#include "Screen.h"

#include <glib/gstdio.h>
#include <rngtk/MainThread.h>
#include <sys/random.h>

#include <deque>
#include <memory>

namespace getitdone {

using facebook::react::Error;
using rngtk::runOnMainThread;

namespace {

GtkApplication* app = nullptr;
// Notifications that were clicked, until JavaScript asks, and JavaScript when it has asked already. Main thread only.
std::deque<std::string> clicked;
std::optional<HostModule::Text> asking;

void giveClicked() {
  if (asking.has_value() && !clicked.empty()) {
    asking->resolve(std::string(clicked.front()));
    clicked.pop_front();
    asking.reset();
  }
}

void onClicked(GSimpleAction*, GVariant* id, gpointer) {
  clicked.emplace_back(g_variant_get_string(id, nullptr));
  g_application_activate(G_APPLICATION(app));
  giveClicked();
}

const bool inFlatpak = g_file_test("/.flatpak-info", G_FILE_TEST_EXISTS);
std::string dataFolder() {
  return std::string(g_get_user_data_dir()) + "/getitdone";
}
std::string autostartFile() {
  return std::string(g_get_user_config_dir()) + "/autostart/" + g_application_get_application_id(G_APPLICATION(app)) + ".desktop";
}
// A Flatpak can't look: the portal only takes requests. So it remembers what it asked for.
std::string autostartMark() {
  return inFlatpak ? dataFolder() + "/starts-at-login" : autostartFile();
}

HostModule::Nothing failed(HostModule::Nothing promise, GError* error) {
  promise.reject(Error(error->message));
  return promise;
}

struct Background {
  HostModule::Nothing promise;
  bool on;
};
void onBackground(GObject* source, GAsyncResult* result, gpointer data) {
  std::unique_ptr<Background> b(static_cast<Background*>(data));
  g_autoptr(GError) error = nullptr;
  if (!xdp_portal_request_background_finish(XDP_PORTAL(source), result, &error)) {
    return b->promise.reject(Error(error != nullptr ? error->message : "Your desktop didn't allow it."));
  }
  if (b->on) {
    g_file_set_contents(autostartMark().c_str(), "", 0, nullptr);
  } else {
    g_unlink(autostartMark().c_str());
  }
  b->promise.resolve();
}

} // namespace

void HostModule::setUp(GtkApplication* application) {
  app = application;
  g_signal_connect(application, "startup", G_CALLBACK(+[](GApplication* a, gpointer) { g_application_hold(a); }), nullptr);
  GSimpleAction* open = g_simple_action_new("getitdone-notification", G_VARIANT_TYPE_STRING);
  g_signal_connect(open, "activate", G_CALLBACK(onClicked), nullptr);
  g_action_map_add_action(G_ACTION_MAP(application), G_ACTION(open));
  g_object_unref(open);
  // With the window closed there'd be no way to end it
  GSimpleAction* quit = g_simple_action_new("getitdone-quit", nullptr);
  g_signal_connect(quit, "activate", G_CALLBACK(+[](GSimpleAction*, GVariant*, gpointer a) { g_application_quit(G_APPLICATION(a)); }), application);
  g_action_map_add_action(G_ACTION_MAP(application), G_ACTION(quit));
  g_object_unref(quit);
  const char* keys[] = {"<Control>q", nullptr};
  gtk_application_set_accels_for_action(application, "app.getitdone-quit", keys);
}

HostModule::HostModule(std::shared_ptr<facebook::react::CallInvoker> jsInvoker) : NativeHostCxxSpec(std::move(jsInvoker)) {}

HostModule::Text HostModule::start(Runtime& rt) {
  Text promise(rt, jsInvoker_);
  unsigned char random[8192];
  for (size_t got = 0; got < sizeof random;) {
    // At most 256 bytes at a time are sure to come whole
    const ssize_t n = getrandom(random + got, std::min<size_t>(256, sizeof random - got), 0);
    if (n < 0) {
      promise.reject(Error("The system has no random numbers."));
      return promise;
    }
    got += n;
  }
  g_autofree char* randomText = g_base64_encode(random, sizeof random);
  g_autoptr(GTimeZone) zone = g_time_zone_new_local();
  // Its name can be a path, or the name of the hour's offset. The zone's proper name is where the link goes
  std::string name = g_time_zone_get_identifier(zone);
  const auto at = name.find("zoneinfo/");
  if (at != std::string::npos) {
    name = name.substr(at + 9);
  }
  if (name.empty() || name.find('/') == std::string::npos) {
    name = "UTC";
  }
  runOnMainThread([promise, name, randomValue = std::string(randomText)]() mutable {
    g_autofree char* folder = g_strescape(dataFolder().c_str(), nullptr);
    const bool starts = g_file_test(autostartMark().c_str(), G_FILE_TEST_EXISTS);
    promise.resolve(
        std::string("{\"version\":\"") + GETITDONE_VERSION + "\",\"folder\":\"" + folder + "\",\"timeZone\":\"" + name + "\",\"random\":\"" + randomValue +
        "\",\"captures\":[\"screen\",\"pick\"],\"startsAtLogin\":" + (starts ? "true" : "false") + ",\"updates\":\"" + (inFlatpak ? "open" : "none") +
        "\",\"asset\":\"GetItDone-linux-x64.flatpak\"}");
  });
  return promise;
}

HostModule::Maybe HostModule::read(Runtime& rt, std::string path) {
  Maybe promise(rt, jsInvoker_);
  g_autofree char* bytes = nullptr;
  gsize length = 0;
  g_autoptr(GError) error = nullptr;
  if (g_file_get_contents(path.c_str(), &bytes, &length, &error)) {
    g_autofree char* text = g_base64_encode(reinterpret_cast<const guchar*>(bytes), length);
    promise.resolve(std::string(text));
  } else if (g_error_matches(error, G_FILE_ERROR, G_FILE_ERROR_NOENT)) {
    promise.resolve(std::nullopt);
  } else {
    promise.reject(Error(error->message));
  }
  return promise;
}

HostModule::Nothing HostModule::write(Runtime& rt, std::string path, std::string base64) {
  Nothing promise(rt, jsInvoker_);
  gsize length = 0;
  g_autofree guchar* bytes = g_base64_decode(base64.c_str(), &length);
  g_autofree char* folder = g_path_get_dirname(path.c_str());
  g_mkdir_with_parents(folder, 0700);
  g_autoptr(GError) error = nullptr;
  // Through a file beside it, so that it's never half written
  if (!g_file_set_contents_full(path.c_str(), reinterpret_cast<const char*>(bytes), length, static_cast<GFileSetContentsFlags>(G_FILE_SET_CONTENTS_CONSISTENT | G_FILE_SET_CONTENTS_DURABLE), 0600, &error)) {
    return failed(promise, error);
  }
  promise.resolve();
  return promise;
}

HostModule::Nothing HostModule::remove(Runtime& rt, std::string path) {
  Nothing promise(rt, jsInvoker_);
  g_unlink(path.c_str());
  promise.resolve();
  return promise;
}

namespace {
Done answer(HostModule::Maybe promise) {
  return [promise](std::string picture, std::string error) mutable {
    if (!error.empty()) {
      promise.reject(Error(error));
    } else if (picture.empty()) {
      promise.resolve(std::nullopt);
    } else {
      promise.resolve(std::move(picture));
    }
  };
}
} // namespace

HostModule::Maybe HostModule::capture(Runtime& rt, std::string how, std::string path, double longSide) {
  Maybe promise(rt, jsInvoker_);
  runOnMainThread([promise, how, path, longSide] { captureScreen(app, how == "pick", path, static_cast<int>(longSide), answer(promise)); });
  return promise;
}

HostModule::Maybe HostModule::pick(Runtime& rt, std::string path, double longSide) {
  Maybe promise(rt, jsInvoker_);
  runOnMainThread([promise, path, longSide] { pickPhoto(app, path, static_cast<int>(longSide), answer(promise)); });
  return promise;
}

HostModule::Nothing HostModule::notify(Runtime& rt, std::string id, std::string title, std::string body) {
  Nothing promise(rt, jsInvoker_);
  runOnMainThread([promise, id, title, body]() mutable {
    g_autoptr(GNotification) notification = g_notification_new(title.c_str());
    g_notification_set_body(notification, body.c_str());
    g_notification_set_priority(notification, G_NOTIFICATION_PRIORITY_HIGH);
    g_notification_set_default_action_and_target(notification, "app.getitdone-notification", "s", id.c_str());
    g_application_send_notification(G_APPLICATION(app), id.c_str(), notification);
    promise.resolve();
  });
  return promise;
}

HostModule::Nothing HostModule::dismiss(Runtime& rt, std::string id) {
  Nothing promise(rt, jsInvoker_);
  runOnMainThread([promise, id]() mutable {
    g_application_withdraw_notification(G_APPLICATION(app), id.c_str());
    promise.resolve();
  });
  return promise;
}

HostModule::Text HostModule::opened(Runtime& rt) {
  Text promise(rt, jsInvoker_);
  runOnMainThread([promise] {
    asking.emplace(promise);
    giveClicked();
  });
  return promise;
}

HostModule::Nothing HostModule::startAtLogin(Runtime& rt, bool on) {
  Nothing promise(rt, jsInvoker_);
  runOnMainThread([promise, on]() mutable {
    if (inFlatpak) {
      if (portal() == nullptr) {
        return promise.reject(Error("Your desktop has no portal, which this needs."));
      }
      g_autoptr(GPtrArray) command = g_ptr_array_new_with_free_func(g_free);
      g_ptr_array_add(command, g_strdup(g_get_prgname()));
      return xdp_portal_request_background(portal(), nullptr, const_cast<char*>("To remind you of tasks"), command, on ? XDP_BACKGROUND_FLAG_AUTOSTART : XDP_BACKGROUND_FLAG_NONE, nullptr, onBackground, new Background{promise, on});
    }
    if (!on) {
      g_unlink(autostartFile().c_str());
      return promise.resolve();
    }
    const char* wrapper = g_getenv("GETITDONE_COMMAND");
    g_autofree char* self = wrapper != nullptr ? g_strdup(wrapper) : g_file_read_link("/proc/self/exe", nullptr);
    g_autofree char* folder = g_path_get_dirname(autostartFile().c_str());
    g_mkdir_with_parents(folder, 0700);
    g_autoptr(GKeyFile) entry = g_key_file_new();
    g_autofree char* exec = g_strdup_printf("\"%s\"", self);
    g_key_file_set_string(entry, "Desktop Entry", "Type", "Application");
    g_key_file_set_string(entry, "Desktop Entry", "Name", "GetItDone");
    g_key_file_set_string(entry, "Desktop Entry", "Exec", exec);
    g_autoptr(GError) error = nullptr;
    if (g_key_file_save_to_file(entry, autostartFile().c_str(), &error)) {
      promise.resolve();
    } else {
      promise.reject(Error(error->message));
    }
  });
  return promise;
}

HostModule::Nothing HostModule::update(Runtime& rt, std::string, std::string) {
  Nothing promise(rt, jsInvoker_);
  promise.reject(Error("This version can't update itself."));
  return promise;
}

} // namespace getitdone
