#pragma once

#include <gtk/gtk.h>
#include <libportal/portal.h>

#include <functional>
#include <string>

namespace getitdone {

// A picture's JSON for JavaScript, or empty when nothing was picked. The second is what went wrong, or empty.
using Done = std::function<void(std::string, std::string)>;

// All of these are for the main thread, and answer on it.
XdpPortal* portal();
void captureScreen(GtkApplication* application, bool interactive, const std::string& to, int longSide, Done done);
void pickPhoto(GtkApplication* application, const std::string& to, int longSide, Done done);

} // namespace getitdone
