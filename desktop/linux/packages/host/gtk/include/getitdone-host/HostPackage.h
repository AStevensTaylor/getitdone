#pragma once

#include <rngtk/Package.h>

#include <memory>

namespace getitdone {

std::unique_ptr<rngtk::Package> createPackage();

} // namespace getitdone
