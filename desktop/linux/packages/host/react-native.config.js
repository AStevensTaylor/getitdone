module.exports = {
  dependency: {
    platforms: {
      gtk: { cmakeTarget: "getitdone_host", packageHeader: "getitdone-host/HostPackage.h", packageFactory: "getitdone::createPackage" },
    },
  },
};
