// The app itself: one window with React Native in it. Closing it leaves the app by the clock, so that reminders come.

#include "pch.h"

#include "App.h"
#include "AutolinkedNativeModules.g.h"
#include "NativeModules.h"

#include "Host.h"

#include <shellapi.h>
#include <windowsx.h>

#include <deque>

namespace {

constexpr UINT TRAY = WM_APP + 1, WAKE = WM_APP + 2;
constexpr UINT OPEN = 1, QUIT = 2;
constexpr wchar_t TRAY_CLASS[] = L"GetItDoneTray";

winrt::Microsoft::UI::Windowing::AppWindow appWindow{nullptr};
winrt::Microsoft::UI::Dispatching::DispatcherQueue mainQueue{nullptr};
HWND tray = nullptr;
UINT taskbarCreated = 0;
// Which one the balloon is about: Windows shows one at a time.
std::string shown;
std::deque<std::string> opened;
std::function<void(std::string)> asking;

void giveOpened() {
  if (asking && !opened.empty()) {
    auto then = std::move(asking);
    asking = nullptr;
    const std::string id = opened.front();
    opened.pop_front();
    then(id);
  }
}

NOTIFYICONDATAW icon() {
  NOTIFYICONDATAW data{sizeof data};
  data.hWnd = tray;
  data.uID = 1;
  return data;
}

void addIcon() {
  auto data = icon();
  data.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP | NIF_SHOWTIP;
  data.uCallbackMessage = TRAY;
  data.hIcon = static_cast<HICON>(LoadImageW(GetModuleHandleW(nullptr), MAKEINTRESOURCEW(1), IMAGE_ICON, GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), LR_SHARED));
  wcscpy_s(data.szTip, L"GetItDone");
  Shell_NotifyIconW(NIM_ADD, &data);
  data.uVersion = NOTIFYICON_VERSION_4;
  Shell_NotifyIconW(NIM_SETVERSION, &data);
}

void showMenu(int x, int y) {
  HMENU menu = CreatePopupMenu();
  AppendMenuW(menu, MF_STRING, OPEN, L"Open GetItDone");
  AppendMenuW(menu, MF_STRING, QUIT, L"Quit");
  SetMenuDefaultItem(menu, OPEN, FALSE);
  // Otherwise it doesn't go away with a click elsewhere
  SetForegroundWindow(tray);
  const auto chosen = TrackPopupMenuEx(menu, TPM_RETURNCMD | TPM_RIGHTBUTTON, x, y, tray, nullptr);
  DestroyMenu(menu);
  if (chosen == OPEN) {
    app::show();
  } else if (chosen == QUIT) {
    app::quit();
  }
}

LRESULT CALLBACK onTray(HWND hwnd, UINT message, WPARAM w, LPARAM l) {
  if (message == WAKE) {
    app::show();
  } else if (message == taskbarCreated && taskbarCreated != 0) {
    // The taskbar started again, without the icon
    addIcon();
  } else if (message == TRAY) {
    switch (LOWORD(l)) {
      case NIN_SELECT:
      case NIN_KEYSELECT:
        app::show();
        break;
      case WM_CONTEXTMENU:
        showMenu(GET_X_LPARAM(w), GET_Y_LPARAM(w));
        break;
      case NIN_BALLOONUSERCLICK:
        app::show();
        opened.push_back(shown);
        giveOpened();
        break;
    }
  } else {
    return DefWindowProcW(hwnd, message, w, l);
  }
  return 0;
}

void makeTray() {
  WNDCLASSW kind{};
  kind.lpfnWndProc = onTray;
  kind.hInstance = GetModuleHandleW(nullptr);
  kind.lpszClassName = TRAY_CLASS;
  RegisterClassW(&kind);
  tray = CreateWindowExW(0, TRAY_CLASS, L"GetItDone", 0, 0, 0, 0, 0, nullptr, nullptr, kind.hInstance, nullptr);
  taskbarCreated = RegisterWindowMessageW(L"TaskbarCreated");
  addIcon();
}

struct Modules : winrt::implements<Modules, winrt::Microsoft::ReactNative::IReactPackageProvider> {
  void CreatePackage(winrt::Microsoft::ReactNative::IReactPackageBuilder const &builder) noexcept {
    AddAttributedModules(builder, true);
  }
};

} // namespace

namespace app {

HWND window() {
  return winrt::Microsoft::UI::GetWindowFromWindowId(appWindow.Id());
}

void show() {
  appWindow.Show();
  if (IsIconic(window())) {
    ShowWindow(window(), SW_RESTORE);
  }
  SetForegroundWindow(window());
}

void hide() {
  appWindow.Hide();
}

void quit() {
  auto data = icon();
  Shell_NotifyIconW(NIM_DELETE, &data);
  appWindow.Destroy();
}

void onMain(std::function<void()> work) {
  mainQueue.TryEnqueue([work = std::move(work)] { work(); });
}

void notify(const std::string &id, const std::wstring &title, const std::wstring &body) {
  shown = id;
  auto data = icon();
  data.uFlags = NIF_INFO | NIF_SHOWTIP;
  data.dwInfoFlags = NIIF_USER | NIIF_LARGE_ICON;
  data.hBalloonIcon = static_cast<HICON>(LoadImageW(GetModuleHandleW(nullptr), MAKEINTRESOURCEW(1), IMAGE_ICON, GetSystemMetrics(SM_CXICON), GetSystemMetrics(SM_CYICON), LR_SHARED));
  wcsncpy_s(data.szInfoTitle, title.c_str(), _TRUNCATE);
  wcsncpy_s(data.szInfo, body.empty() ? L" " : body.c_str(), _TRUNCATE);
  Shell_NotifyIconW(NIM_MODIFY, &data);
}

void dismiss(const std::string &id) {
  if (id != shown) {
    return;
  }
  shown.clear();
  auto data = icon();
  data.uFlags = NIF_INFO | NIF_SHOWTIP;
  Shell_NotifyIconW(NIM_MODIFY, &data);
}

void onOpened(std::function<void(std::string)> then) {
  asking = std::move(then);
  giveOpened();
}

std::wstring wide(const std::string &text) {
  return std::wstring(winrt::to_hstring(text));
}

std::string narrow(const std::wstring &text) {
  return winrt::to_string(text);
}

} // namespace app

_Use_decl_annotations_ int CALLBACK WinMain(HINSTANCE, HINSTANCE, PSTR commandLine, int) {
  // Only one at a time: opening it again shows the one that's there
  CreateMutexW(nullptr, FALSE, L"GetItDone-app.getitdone.desktop");
  if (GetLastError() == ERROR_ALREADY_EXISTS) {
    AllowSetForegroundWindow(ASFW_ANY);
    PostMessageW(FindWindowW(TRAY_CLASS, nullptr), WAKE, 0, 0);
    return 0;
  }
  const bool background = strstr(commandLine, "--background") != nullptr;

  winrt::init_apartment(winrt::apartment_type::single_threaded);
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

  WCHAR folder[MAX_PATH];
  GetModuleFileNameW(nullptr, folder, MAX_PATH);
  PathCchRemoveFileSpec(folder, MAX_PATH);

  auto native{winrt::Microsoft::ReactNative::ReactNativeAppBuilder().Build()};
  auto settings{native.ReactNativeHost().InstanceSettings()};
  RegisterAutolinkedNativeModulePackages(settings.PackageProviders());
  settings.PackageProviders().Append(winrt::make<Modules>());
  settings.BundleRootPath(std::wstring(L"file://").append(folder).append(L"\\Bundle\\").c_str());
  settings.JavaScriptBundleFile(L"index.windows");
  settings.DebugBundlePath(L"index");
#if BUNDLE
  settings.UseFastRefresh(false);
#else
  settings.UseFastRefresh(true);
#endif
#if _DEBUG
  settings.UseDirectDebugger(true);
  settings.UseDeveloperSupport(true);
#else
  settings.UseDirectDebugger(false);
  settings.UseDeveloperSupport(false);
#endif

  appWindow = native.AppWindow();
  mainQueue = winrt::Microsoft::UI::Dispatching::DispatcherQueue::GetForCurrentThread();
  makeTray();
  appWindow.Title(L"GetItDone");
  SendMessageW(app::window(), WM_SETICON, ICON_BIG, reinterpret_cast<LPARAM>(LoadIconW(GetModuleHandleW(nullptr), MAKEINTRESOURCEW(1))));
  // In the middle, and no larger than fits
  const double scale = GetDpiForWindow(app::window()) / 96.0;
  RECT work{};
  SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0);
  const int width = std::min(static_cast<int>(720 * scale), static_cast<int>(work.right - work.left));
  const int height = std::min(static_cast<int>(860 * scale), static_cast<int>(work.bottom - work.top));
  appWindow.MoveAndResize({static_cast<int>(work.left + (work.right - work.left - width) / 2), static_cast<int>(work.top + (work.bottom - work.top - height) / 2), width, height});
  appWindow.Closing([](auto const &, winrt::Microsoft::UI::Windowing::AppWindowClosingEventArgs const &args) {
    args.Cancel(true);
    app::hide();
  });
  if (background) {
    // Starting shows it
    app::onMain(app::hide);
  }

  native.ReactViewOptions().ComponentName(L"GetItDone");
  native.Start();
  return 0;
}
