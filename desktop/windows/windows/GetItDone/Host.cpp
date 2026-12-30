#include "pch.h"

#include "Host.h"

#include "App.h"
#include "Screen.h"

#include <bcrypt.h>
#include <shellapi.h>
#include <shlobj.h>
#include <wincrypt.h>

#include <filesystem>
#include <fstream>

namespace {

namespace fs = std::filesystem;
constexpr wchar_t RUN[] = L"Software\\Microsoft\\Windows\\CurrentVersion\\Run";

std::string toBase64(const std::vector<BYTE> &bytes) {
  if (bytes.empty()) {
    return "";
  }
  DWORD length = 0;
  constexpr DWORD HOW = CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF;
  CryptBinaryToStringA(bytes.data(), static_cast<DWORD>(bytes.size()), HOW, nullptr, &length);
  std::string text(length, '\0');
  CryptBinaryToStringA(bytes.data(), static_cast<DWORD>(bytes.size()), HOW, text.data(), &length);
  text.resize(length);
  return text;
}

std::vector<BYTE> fromBase64(const std::string &text) {
  if (text.empty()) {
    return {};
  }
  DWORD length = 0;
  winrt::check_bool(CryptStringToBinaryA(text.data(), static_cast<DWORD>(text.size()), CRYPT_STRING_BASE64, nullptr, &length, nullptr, nullptr));
  std::vector<BYTE> bytes(length);
  winrt::check_bool(CryptStringToBinaryA(text.data(), static_cast<DWORD>(text.size()), CRYPT_STRING_BASE64, bytes.data(), &length, nullptr, nullptr));
  return bytes;
}

std::string escaped(const std::string &text) {
  std::string out;
  for (const char c : text) {
    if (c == '"' || c == '\\') {
      out += '\\';
    }
    out += c;
  }
  return out;
}

std::wstring self() {
  std::vector<wchar_t> path(32768);
  return std::wstring(path.data(), GetModuleFileNameW(nullptr, path.data(), static_cast<DWORD>(path.size())));
}

fs::path dataFolder() {
  PWSTR local = nullptr;
  winrt::check_hresult(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &local));
  const fs::path folder = fs::path(local) / L"GetItDone";
  CoTaskMemFree(local);
  return folder;
}

// Through a file beside it, so that it's never half written.
void writeWhole(const fs::path &path, const std::vector<BYTE> &bytes) {
  fs::create_directories(path.parent_path());
  fs::path beside = path;
  beside += L".new";
  HANDLE file = CreateFileW(beside.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
  winrt::check_bool(file != INVALID_HANDLE_VALUE);
  DWORD written = 0;
  const bool worked = WriteFile(file, bytes.data(), static_cast<DWORD>(bytes.size()), &written, nullptr) && written == bytes.size() && FlushFileBuffers(file);
  CloseHandle(file);
  winrt::check_bool(worked);
  winrt::check_bool(MoveFileExW(beside.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH));
}

template <class T, class Work>
void attempt(const T &promise, Work &&work) noexcept {
  try {
    work();
  } catch (winrt::hresult_error const &e) {
    promise.Reject(e.message().c_str());
  } catch (std::exception const &e) {
    promise.Reject(e.what());
  }
}

Done answer(const Host::Maybe &promise) {
  return [promise](std::string picture, std::string error) {
    if (!error.empty()) {
      promise.Reject(error.c_str());
    } else if (picture.empty()) {
      promise.Resolve(std::nullopt);
    } else {
      promise.Resolve(picture);
    }
  };
}

winrt::fire_and_forget download(std::wstring url, std::string sha256, Host::Nothing promise) {
  try {
    co_await winrt::resume_background();
    winrt::Windows::Web::Http::HttpClient client;
    const auto response = co_await client.GetAsync(winrt::Windows::Foundation::Uri(url));
    response.EnsureSuccessStatusCode();
    const auto buffer = co_await response.Content().ReadAsBufferAsync();
    const std::vector<BYTE> bytes(buffer.data(), buffer.data() + buffer.Length());

    BYTE digest[32];
    winrt::check_nt(BCryptHash(BCRYPT_SHA256_ALG_HANDLE, nullptr, 0, const_cast<BYTE *>(bytes.data()), static_cast<ULONG>(bytes.size()), digest, sizeof digest));
    std::string hex;
    for (const BYTE b : digest) {
      hex += "0123456789abcdef"[b >> 4];
      hex += "0123456789abcdef"[b & 15];
    }
    if (hex != sha256) {
      promise.Reject("The update isn't what GitHub says it should be, so it wasn't installed.");
      co_return;
    }
    const fs::path installer = dataFolder() / L"update" / L"GetItDone-windows-x64.exe";
    writeWhole(installer, bytes);
    // It opens the app again afterwards
    const auto started = reinterpret_cast<INT_PTR>(ShellExecuteW(nullptr, L"open", installer.c_str(), L"/VERYSILENT /SUPPRESSMSGBOXES /NORESTART", nullptr, SW_SHOWNORMAL));
    if (started <= 32) {
      promise.Reject("The update couldn't be started.");
      co_return;
    }
    promise.Resolve();
    app::onMain(app::quit);
  } catch (...) {
    promise.Reject("The update couldn't be downloaded. Try again later.");
  }
}

} // namespace

void Host::Start(Text &&promise) noexcept {
  attempt(promise, [&] {
    std::vector<BYTE> random(8192);
    winrt::check_nt(BCryptGenRandom(nullptr, random.data(), static_cast<ULONG>(random.size()), BCRYPT_USE_SYSTEM_PREFERRED_RNG));
    const auto zone = winrt::to_string(winrt::Windows::Globalization::Calendar().GetTimeZone());
    const bool starts = RegGetValueW(HKEY_CURRENT_USER, RUN, L"GetItDone", RRF_RT_REG_SZ, nullptr, nullptr, nullptr) == ERROR_SUCCESS;
    promise.Resolve(
        "{\"version\":\"" APP_VERSION "\",\"folder\":\"" + escaped(app::narrow(dataFolder().wstring())) + "\",\"timeZone\":\"" + escaped(zone) + "\",\"random\":\"" + toBase64(random) +
        "\",\"captures\":[\"screen\",\"pick\"],\"startsAtLogin\":" + (starts ? "true" : "false") + ",\"updates\":\"install\",\"asset\":\"GetItDone-windows-x64.exe\"}");
  });
}

void Host::Read(std::string path, Maybe &&promise) noexcept {
  attempt(promise, [&] {
    const fs::path file = app::wide(path);
    if (!fs::exists(file)) {
      return promise.Resolve(std::nullopt);
    }
    std::ifstream in(file, std::ios::binary);
    std::vector<BYTE> bytes{std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>()};
    if (!in) {
      return promise.Reject("The file can't be read.");
    }
    promise.Resolve(toBase64(bytes));
  });
}

void Host::Write(std::string path, std::string base64, Nothing &&promise) noexcept {
  attempt(promise, [&] {
    writeWhole(app::wide(path), fromBase64(base64));
    promise.Resolve();
  });
}

void Host::Remove(std::string path, Nothing &&promise) noexcept {
  attempt(promise, [&] {
    std::error_code gone;
    fs::remove(app::wide(path), gone);
    promise.Resolve();
  });
}

void Host::Capture(std::string how, std::string path, double longSide, Maybe &&promise) noexcept {
  app::onMain([=] { captureScreen(how == "pick", app::wide(path), static_cast<int>(longSide), answer(promise)); });
}

void Host::Pick(std::string path, double longSide, Maybe &&promise) noexcept {
  app::onMain([=] { pickPhoto(app::wide(path), static_cast<int>(longSide), answer(promise)); });
}

void Host::Notify(std::string id, std::string title, std::string body, Nothing &&promise) noexcept {
  app::onMain([=] {
    app::notify(id, app::wide(title), app::wide(body));
    promise.Resolve();
  });
}

void Host::Dismiss(std::string id, Nothing &&promise) noexcept {
  app::onMain([=] {
    app::dismiss(id);
    promise.Resolve();
  });
}

void Host::Opened(Text &&promise) noexcept {
  app::onMain([=] { app::onOpened([promise](std::string id) { promise.Resolve(id); }); });
}

void Host::StartAtLogin(bool on, Nothing &&promise) noexcept {
  attempt(promise, [&] {
    if (on) {
      const std::wstring command = L"\"" + self() + L"\" --background";
      winrt::check_win32(RegSetKeyValueW(HKEY_CURRENT_USER, RUN, L"GetItDone", REG_SZ, command.c_str(), static_cast<DWORD>((command.size() + 1) * sizeof(wchar_t))));
    } else {
      RegDeleteKeyValueW(HKEY_CURRENT_USER, RUN, L"GetItDone");
    }
    promise.Resolve();
  });
}

void Host::Update(std::string url, std::string sha256, Nothing &&promise) noexcept {
  download(app::wide(url), sha256, promise);
}
