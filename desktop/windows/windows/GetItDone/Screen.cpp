// Pictures of the screen, and photos from files, kept as JPEGs.

#include "pch.h"

#include "Screen.h"

#include "App.h"

#include <commdlg.h>
#include <dwmapi.h>
#include <shlwapi.h>
#include <wincodec.h>
#include <windowsx.h>

#include <algorithm>
#include <filesystem>
#include <memory>

namespace {

using winrt::check_hresult;
using winrt::com_ptr;

std::string quoted(const std::string &text) {
  std::string out = "\"";
  for (const char c : text) {
    if (c == '"' || c == '\\') {
      out += '\\';
    }
    out += static_cast<unsigned char>(c) < 32 ? ' ' : c;
  }
  return out + "\"";
}

com_ptr<IWICImagingFactory> images() {
  return winrt::create_instance<IWICImagingFactory>(CLSID_WICImagingFactory);
}

// Shrinks a picture and keeps it, without the details that photos carry.
std::string keep(IWICImagingFactory *factory, IWICBitmapSource *picture, const std::wstring &to, int longSide, const std::string &name, const std::string &type) {
  UINT width = 0, height = 0;
  check_hresult(picture->GetSize(&width, &height));
  const double scale = std::min(1.0, static_cast<double>(longSide) / std::max(width, height));
  const UINT w = std::max(1u, static_cast<UINT>(width * scale)), h = std::max(1u, static_cast<UINT>(height * scale));
  com_ptr<IWICBitmapScaler> scaled;
  check_hresult(factory->CreateBitmapScaler(scaled.put()));
  check_hresult(scaled->Initialize(picture, w, h, WICBitmapInterpolationModeFant));
  // JPEG has no transparency: put it on white
  com_ptr<IWICFormatConverter> pixels;
  check_hresult(factory->CreateFormatConverter(pixels.put()));
  check_hresult(pixels->Initialize(scaled.get(), GUID_WICPixelFormat32bppPBGRA, WICBitmapDitherTypeNone, nullptr, 0, WICBitmapPaletteTypeCustom));
  std::vector<BYTE> in(static_cast<size_t>(w) * h * 4), out(static_cast<size_t>(w) * h * 3);
  check_hresult(pixels->CopyPixels(nullptr, w * 4, static_cast<UINT>(in.size()), in.data()));
  for (size_t i = 0; i < static_cast<size_t>(w) * h; i++) {
    for (size_t c = 0; c < 3; c++) {
      out[i * 3 + c] = static_cast<BYTE>(std::min(255, in[i * 4 + c] + 255 - in[i * 4 + 3]));
    }
  }

  std::filesystem::create_directories(std::filesystem::path(to).parent_path());
  com_ptr<IWICStream> stream;
  check_hresult(factory->CreateStream(stream.put()));
  check_hresult(stream->InitializeFromFilename(to.c_str(), GENERIC_WRITE));
  com_ptr<IWICBitmapEncoder> encoder;
  check_hresult(factory->CreateEncoder(GUID_ContainerFormatJpeg, nullptr, encoder.put()));
  check_hresult(encoder->Initialize(stream.get(), WICBitmapEncoderNoCache));
  com_ptr<IWICBitmapFrameEncode> frame;
  com_ptr<IPropertyBag2> options;
  check_hresult(encoder->CreateNewFrame(frame.put(), options.put()));
  PROPBAG2 option{};
  wchar_t quality[] = L"ImageQuality";
  option.pstrName = quality;
  VARIANT value{};
  value.vt = VT_R4;
  value.fltVal = 0.88f;
  check_hresult(options->Write(1, &option, &value));
  check_hresult(frame->Initialize(options.get()));
  check_hresult(frame->SetSize(w, h));
  WICPixelFormatGUID format = GUID_WICPixelFormat24bppBGR;
  check_hresult(frame->SetPixelFormat(&format));
  check_hresult(frame->WritePixels(h, w * 3, static_cast<UINT>(out.size()), out.data()));
  check_hresult(frame->Commit());
  check_hresult(encoder->Commit());
  return "{\"width\":" + std::to_string(width) + ",\"height\":" + std::to_string(height) + ",\"name\":" + quoted(name) + ",\"type\":" + quoted(type) + "}";
}

std::string keepFile(const std::wstring &path, const std::wstring &to, int longSide) {
  auto factory = images();
  com_ptr<IWICBitmapDecoder> decoder;
  check_hresult(factory->CreateDecoderFromFilename(path.c_str(), nullptr, GENERIC_READ, WICDecodeMetadataCacheOnDemand, decoder.put()));
  com_ptr<IWICBitmapFrameDecode> frame;
  check_hresult(decoder->GetFrame(0, frame.put()));
  // Phones store photos sideways, with a note saying so
  auto turn = WICBitmapTransformRotate0;
  com_ptr<IWICMetadataQueryReader> about;
  if (SUCCEEDED(frame->GetMetadataQueryReader(about.put()))) {
    PROPVARIANT value;
    PropVariantInit(&value);
    if (SUCCEEDED(about->GetMetadataByName(L"System.Photo.Orientation", &value)) && value.vt == VT_UI2) {
      constexpr WICBitmapTransformOptions TURNS[] = {WICBitmapTransformRotate0, WICBitmapTransformRotate0, WICBitmapTransformFlipHorizontal, WICBitmapTransformRotate180, WICBitmapTransformFlipVertical,
          static_cast<WICBitmapTransformOptions>(WICBitmapTransformRotate90 | WICBitmapTransformFlipHorizontal), WICBitmapTransformRotate90,
          static_cast<WICBitmapTransformOptions>(WICBitmapTransformRotate270 | WICBitmapTransformFlipHorizontal), WICBitmapTransformRotate270};
      turn = value.uiVal <= 8 ? TURNS[value.uiVal] : turn;
    }
    PropVariantClear(&value);
  }
  // Turning reads the pixels out of order, which needs them all in memory
  com_ptr<IWICBitmap> whole;
  check_hresult(factory->CreateBitmapFromSource(frame.get(), WICBitmapCacheOnLoad, whole.put()));
  com_ptr<IWICBitmapFlipRotator> upright;
  check_hresult(factory->CreateBitmapFlipRotator(upright.put()));
  check_hresult(upright->Initialize(whole.get(), turn));
  GUID container{};
  decoder->GetContainerFormat(&container);
  const std::string type = container == GUID_ContainerFormatPng ? "image/png" : container == GUID_ContainerFormatJpeg ? "image/jpeg" : "";
  return keep(factory.get(), upright.get(), to, longSide, app::narrow(std::filesystem::path(path).filename().wstring()), type);
}

// A piece of what was on the screen, which stays as it was.
struct Shot {
  HBITMAP bitmap = nullptr;
  // Where it is among all the screens
  RECT area{};
  ~Shot() {
    DeleteObject(bitmap);
  }
};

std::unique_ptr<Shot> shoot() {
  auto shot = std::make_unique<Shot>();
  shot->area.left = GetSystemMetrics(SM_XVIRTUALSCREEN);
  shot->area.top = GetSystemMetrics(SM_YVIRTUALSCREEN);
  shot->area.right = shot->area.left + GetSystemMetrics(SM_CXVIRTUALSCREEN);
  shot->area.bottom = shot->area.top + GetSystemMetrics(SM_CYVIRTUALSCREEN);
  const int w = shot->area.right - shot->area.left, h = shot->area.bottom - shot->area.top;
  HDC screen = GetDC(nullptr), copy = CreateCompatibleDC(screen);
  shot->bitmap = CreateCompatibleBitmap(screen, w, h);
  const auto before = SelectObject(copy, shot->bitmap);
  const bool worked = BitBlt(copy, 0, 0, w, h, screen, shot->area.left, shot->area.top, SRCCOPY | CAPTUREBLT);
  SelectObject(copy, before);
  DeleteDC(copy);
  ReleaseDC(nullptr, screen);
  return worked ? std::move(shot) : nullptr;
}

// `part` is counted from the shot's own corner.
std::string keepShot(const Shot &shot, const RECT &part, const std::wstring &to, int longSide) {
  auto factory = images();
  com_ptr<IWICBitmap> whole;
  check_hresult(factory->CreateBitmapFromHBITMAP(shot.bitmap, nullptr, WICBitmapIgnoreAlpha, whole.put()));
  com_ptr<IWICBitmapClipper> clip;
  check_hresult(factory->CreateBitmapClipper(clip.put()));
  const WICRect area{part.left, part.top, part.right - part.left, part.bottom - part.top};
  check_hresult(clip->Initialize(whole.get(), &area));
  return keep(factory.get(), clip.get(), to, longSide, "screenshot.png", "image/png");
}

void attempt(const Done &done, const char *otherwise, const std::function<std::string()> &make) {
  std::string picture, error;
  try {
    picture = make();
  } catch (...) {
    error = otherwise;
  }
  done(picture, error);
}

// Choosing a part: a window over everything, with the shot in it. A drag marks an area, and a click a window.
struct Chooser {
  std::unique_ptr<Shot> shot;
  std::vector<RECT> windows;
  std::function<void(std::optional<RECT>, const Shot &)> then;
  POINT from{}, at{};
  bool down = false;

  RECT marked() const {
    RECT r{std::min(from.x, at.x), std::min(from.y, at.y), std::max(from.x, at.x), std::max(from.y, at.y)};
    if (down && r.right - r.left > 4 && r.bottom - r.top > 4) {
      return r;
    }
    // The windows are in order from the top one
    for (const RECT &w : windows) {
      if (PtInRect(&w, at)) {
        return w;
      }
    }
    return {0, 0, shot->area.right - shot->area.left, shot->area.bottom - shot->area.top};
  }
};

void paint(HWND hwnd, const Chooser &c) {
  PAINTSTRUCT ps;
  HDC to = BeginPaint(hwnd, &ps);
  const int w = c.shot->area.right - c.shot->area.left, h = c.shot->area.bottom - c.shot->area.top;
  HDC from = CreateCompatibleDC(to), whole = CreateCompatibleDC(to);
  HBITMAP canvas = CreateCompatibleBitmap(to, w, h);
  const auto a = SelectObject(from, c.shot->bitmap), b = SelectObject(whole, canvas);
  // Everything darker, but for what's marked
  BitBlt(whole, 0, 0, w, h, nullptr, 0, 0, BLACKNESS);
  AlphaBlend(whole, 0, 0, w, h, from, 0, 0, w, h, {AC_SRC_OVER, 0, 130, 0});
  const RECT r = c.marked();
  BitBlt(whole, r.left, r.top, r.right - r.left, r.bottom - r.top, from, r.left, r.top, SRCCOPY);
  HBRUSH edge = CreateSolidBrush(RGB(217, 119, 6));
  FrameRect(whole, &r, edge);
  DeleteObject(edge);
  BitBlt(to, 0, 0, w, h, whole, 0, 0, SRCCOPY);
  SelectObject(from, a);
  SelectObject(whole, b);
  DeleteObject(canvas);
  DeleteDC(from);
  DeleteDC(whole);
  EndPaint(hwnd, &ps);
}

LRESULT CALLBACK onChooser(HWND hwnd, UINT message, WPARAM w, LPARAM l) {
  auto *c = reinterpret_cast<Chooser *>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
  const auto finish = [&](bool chosen) {
    std::unique_ptr<Chooser> done(c);
    SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
    ReleaseCapture();
    const RECT area = done->marked();
    DestroyWindow(hwnd);
    done->then(chosen ? std::optional(area) : std::nullopt, *done->shot);
  };
  if (c == nullptr) {
    return DefWindowProcW(hwnd, message, w, l);
  }
  switch (message) {
    case WM_PAINT:
      paint(hwnd, *c);
      return 0;
    case WM_ERASEBKGND:
      return 1;
    case WM_LBUTTONDOWN:
      SetCapture(hwnd);
      c->from = c->at = {GET_X_LPARAM(l), GET_Y_LPARAM(l)};
      c->down = true;
      return 0;
    case WM_MOUSEMOVE:
      c->at = {GET_X_LPARAM(l), GET_Y_LPARAM(l)};
      InvalidateRect(hwnd, nullptr, FALSE);
      return 0;
    case WM_LBUTTONUP:
      if (c->down) {
        finish(true);
      }
      return 0;
    case WM_RBUTTONUP:
      finish(false);
      return 0;
    case WM_KEYDOWN:
      if (w == VK_ESCAPE) {
        finish(false);
      } else if (w == VK_RETURN) {
        finish(true);
      }
      return 0;
    case WM_CLOSE:
      finish(false);
      return 0;
  }
  return DefWindowProcW(hwnd, message, w, l);
}

BOOL CALLBACK addWindow(HWND hwnd, LPARAM data) {
  auto *c = reinterpret_cast<Chooser *>(data);
  DWORD cloaked = 0;
  DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &cloaked, sizeof cloaked);
  RECT r{};
  if (IsWindowVisible(hwnd) && !IsIconic(hwnd) && cloaked == 0 && (GetWindowLongW(hwnd, GWL_EXSTYLE) & WS_EX_TRANSPARENT) == 0 &&
      SUCCEEDED(DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, &r, sizeof r))) {
    RECT seen{};
    if (IntersectRect(&seen, &r, &c->shot->area)) {
      OffsetRect(&seen, -c->shot->area.left, -c->shot->area.top);
      c->windows.push_back(seen);
    }
  }
  return TRUE;
}

void choose(std::unique_ptr<Shot> shot, std::function<void(std::optional<RECT>, const Shot &)> then) {
  static const ATOM kind = [] {
    WNDCLASSW k{};
    k.lpfnWndProc = onChooser;
    k.hInstance = GetModuleHandleW(nullptr);
    k.hCursor = LoadCursorW(nullptr, IDC_CROSS);
    k.lpszClassName = L"GetItDoneChooser";
    return RegisterClassW(&k);
  }();
  auto c = std::make_unique<Chooser>();
  c->shot = std::move(shot);
  c->then = std::move(then);
  EnumWindows(addWindow, reinterpret_cast<LPARAM>(c.get()));
  const RECT r = c->shot->area;
  GetCursorPos(&c->at);
  c->at.x -= r.left;
  c->at.y -= r.top;
  HWND hwnd = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW, MAKEINTATOM(kind), L"Capture a window or area", WS_POPUP, r.left, r.top, r.right - r.left, r.bottom - r.top, nullptr, nullptr, GetModuleHandleW(nullptr), nullptr);
  if (hwnd == nullptr) {
    return c->then(std::nullopt, *c->shot);
  }
  SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(c.release()));
  ShowWindow(hwnd, SW_SHOW);
  SetForegroundWindow(hwnd);
  SetFocus(hwnd);
}

struct Capture {
  bool pick;
  std::wstring to;
  int longSide;
  Done done;
};

void CALLBACK takeShot(HWND hwnd, UINT, UINT_PTR data, DWORD) {
  KillTimer(hwnd, data);
  const std::shared_ptr<Capture> c(reinterpret_cast<Capture *>(data));
  constexpr const char *FAILED_TEXT = "The screen couldn't be captured.";
  auto shot = shoot();
  if (shot == nullptr) {
    app::show();
    return c->done("", FAILED_TEXT);
  }
  if (!c->pick) {
    app::show();
    // The one that the app is on: all of them in one picture would be too small to read
    MONITORINFO monitor{sizeof monitor};
    GetMonitorInfoW(MonitorFromWindow(app::window(), MONITOR_DEFAULTTONEAREST), &monitor);
    RECT part = monitor.rcMonitor;
    OffsetRect(&part, -shot->area.left, -shot->area.top);
    return attempt(c->done, FAILED_TEXT, [&] { return keepShot(*shot, part, c->to, c->longSide); });
  }
  choose(std::move(shot), [c, FAILED_TEXT](std::optional<RECT> part, const Shot &from) {
    app::show();
    attempt(c->done, FAILED_TEXT, [&] { return part.has_value() ? keepShot(from, *part, c->to, c->longSide) : std::string(); });
  });
}

} // namespace

void captureScreen(bool pick, std::wstring to, int longSide, Done done) {
  app::hide();
  // Windows fades it out
  SetTimer(app::window(), reinterpret_cast<UINT_PTR>(new Capture{pick, std::move(to), longSide, std::move(done)}), 400, takeShot);
}

void pickPhoto(std::wstring to, int longSide, Done done) {
  std::vector<wchar_t> path(32768);
  OPENFILENAMEW ask{sizeof ask};
  ask.hwndOwner = app::window();
  ask.lpstrFilter = L"Photos\0*.jpg;*.jpeg;*.png;*.heic;*.heif;*.webp;*.bmp;*.gif;*.tif;*.tiff\0";
  ask.lpstrFile = path.data();
  ask.nMaxFile = static_cast<DWORD>(path.size());
  ask.lpstrTitle = L"Choose a photo";
  ask.Flags = OFN_FILEMUSTEXIST | OFN_NOCHANGEDIR | OFN_HIDEREADONLY;
  if (!GetOpenFileNameW(&ask)) {
    return done("", "");
  }
  attempt(done, "That photo can't be opened. Try a JPEG or PNG.", [&] { return keepFile(path.data(), to, longSide); });
}
