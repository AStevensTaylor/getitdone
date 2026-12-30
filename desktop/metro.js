// Which file each import means in the desktop builds: the app's own files get stand-ins for Expo's packages.

const path = require("node:path");

const SHIMS = {
  "react-native": "react-native.js",
  // What the build tools have already made of it by then
  "react-native-macos": "react-native.js",
  "react-native-windows": "react-native.js",
  "expo-crypto": "expo-crypto.ts",
  "expo-file-system": "expo-file-system.ts",
  "expo-file-system/legacy": "expo-file-system-legacy.ts",
  "expo-notifications": "expo-notifications.ts",
  "expo-sqlite/kv-store": "expo-sqlite-kv-store.ts",
  "expo-status-bar": "expo-status-bar.ts",
  "react-native-safe-area-context": "safe-area-context.tsx",
  "@react-native-community/datetimepicker": "datetimepicker.ts",
};

/** Add them to a Metro config. `app` is the folder that prepare.js fills. */
module.exports = function withShims(config, app) {
  const before = config.resolver?.resolveRequest;
  const from = path.join(app, "src") + path.sep;
  return {
    ...config,
    resolver: {
      ...config.resolver,
      resolveRequest(context, name, platform) {
        const shim = context.originModulePath.startsWith(from) && SHIMS[name];
        if (shim) return { type: "sourceFile", filePath: path.join(app, "shims", shim) };
        return (before ?? context.resolveRequest)(context, name, platform);
      },
    },
  };
};
