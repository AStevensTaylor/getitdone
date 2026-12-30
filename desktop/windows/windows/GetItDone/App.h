#pragma once

#include <functional>
#include <string>

// The window, and the icon by the clock that keeps the app around, and gives its notifications.
namespace app {

HWND window();
void show();
void hide();
void quit();
// Do it on the thread that windows belong to.
void onMain(std::function<void()> work);

void notify(const std::string &id, const std::wstring &title, const std::wstring &body);
void dismiss(const std::string &id);
// Calls back once, when a notification is opened, or right away if one was already.
void onOpened(std::function<void(std::string)> then);

std::wstring wide(const std::string &text);
std::string narrow(const std::wstring &text);

} // namespace app
