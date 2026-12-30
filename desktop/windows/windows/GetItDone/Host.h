#pragma once

#include "NativeModules.h"

// What the app's JavaScript can ask of Windows: see desktop/NativeHost.ts.
REACT_MODULE(Host, L"GetItDoneHost")
struct Host {
  using Text = winrt::Microsoft::ReactNative::ReactPromise<std::string>;
  using Maybe = winrt::Microsoft::ReactNative::ReactPromise<std::optional<std::string>>;
  using Nothing = winrt::Microsoft::ReactNative::ReactPromise<void>;

  REACT_METHOD(Start, L"start")
  void Start(Text &&promise) noexcept;
  REACT_METHOD(Read, L"read")
  void Read(std::string path, Maybe &&promise) noexcept;
  REACT_METHOD(Write, L"write")
  void Write(std::string path, std::string base64, Nothing &&promise) noexcept;
  REACT_METHOD(Remove, L"remove")
  void Remove(std::string path, Nothing &&promise) noexcept;
  REACT_METHOD(Capture, L"capture")
  void Capture(std::string how, std::string path, double longSide, Maybe &&promise) noexcept;
  REACT_METHOD(Pick, L"pick")
  void Pick(std::string path, double longSide, Maybe &&promise) noexcept;
  REACT_METHOD(Notify, L"notify")
  void Notify(std::string id, std::string title, std::string body, Nothing &&promise) noexcept;
  REACT_METHOD(Dismiss, L"dismiss")
  void Dismiss(std::string id, Nothing &&promise) noexcept;
  REACT_METHOD(Opened, L"opened")
  void Opened(Text &&promise) noexcept;
  REACT_METHOD(StartAtLogin, L"startAtLogin")
  void StartAtLogin(bool on, Nothing &&promise) noexcept;
  REACT_METHOD(Update, L"update")
  void Update(std::string url, std::string sha256, Nothing &&promise) noexcept;
};
