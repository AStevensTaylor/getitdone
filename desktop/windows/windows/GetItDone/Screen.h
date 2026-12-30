#pragma once

#include <functional>
#include <string>

// What it made, as JSON for JavaScript, or nothing when the person changed their mind. Or what went wrong.
using Done = std::function<void(std::string picture, std::string error)>;

// Both on the main thread, which is also where they call back.
void captureScreen(bool pick, std::wstring to, int longSide, Done done);
void pickPhoto(std::wstring to, int longSide, Done done);
