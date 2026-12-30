#pragma once

#include <GetItDoneHostSpec/GetItDoneHostSpecJSI.h>
#include <React/Bridging.h>
#include <gtk/gtk.h>

#include <optional>
#include <string>

namespace getitdone {

// The app's NativeHost.ts on GTK.
class HostModule : public facebook::react::NativeHostCxxSpec<HostModule> {
 public:
  using Text = facebook::react::AsyncPromise<std::string>;
  using Maybe = facebook::react::AsyncPromise<std::optional<std::string>>;
  using Nothing = facebook::react::AsyncPromise<>;
  using Runtime = facebook::jsi::Runtime;

  explicit HostModule(std::shared_ptr<facebook::react::CallInvoker> jsInvoker);

  // Keeps the app running without its window, for reminders, and takes clicks on them.
  static void setUp(GtkApplication* application);

  Text start(Runtime& rt);
  Maybe read(Runtime& rt, std::string path);
  Nothing write(Runtime& rt, std::string path, std::string base64);
  Nothing remove(Runtime& rt, std::string path);
  Maybe capture(Runtime& rt, std::string how, std::string path, double longSide);
  Maybe pick(Runtime& rt, std::string path, double longSide);
  Nothing notify(Runtime& rt, std::string id, std::string title, std::string body);
  Nothing dismiss(Runtime& rt, std::string id);
  Text opened(Runtime& rt);
  Nothing startAtLogin(Runtime& rt, bool on);
  Nothing update(Runtime& rt, std::string url, std::string sha256);
};

} // namespace getitdone
