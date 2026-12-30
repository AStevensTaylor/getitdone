#include <getitdone-host/HostPackage.h>

#include "HostModule.h"

namespace getitdone {

namespace {

class HostPackage : public rngtk::Package {
 public:
  std::string name() const override {
    return "getitdone-host";
  }
  std::shared_ptr<facebook::react::TurboModule> getTurboModule(
      const std::string& name,
      const rngtk::ReactContext& context) override {
    return name == HostModule::kModuleName ? std::make_shared<HostModule>(context.jsInvoker()) : nullptr;
  }
  void applicationCreated(GtkApplication* application) override {
    HostModule::setUp(application);
  }
};

} // namespace

std::unique_ptr<rngtk::Package> createPackage() {
  return std::make_unique<HostPackage>();
}

} // namespace getitdone
