const path = require("node:path");
const { getDefaultConfig, mergeConfig } = require("@react-native/metro-config");
const withShims = require("./app/metro.js");

// What the Windows build writes while Metro looks on
const built = path.join(__dirname, "windows").replace(/[/\\]/g, "[/\\\\]");
module.exports = withShims(mergeConfig(getDefaultConfig(__dirname), {
  resolver: { blockList: [new RegExp(`${built}[/\\\\].*`), /.*\.ProjectImports\.zip/] },
}), path.join(__dirname, "app"));
