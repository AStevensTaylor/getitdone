const path = require("node:path");
const { getDefaultConfig } = require("@react-native-gtk/gtk/metro-config");
const withShims = require("./app/metro.js");

module.exports = withShims(getDefaultConfig(__dirname), path.join(__dirname, "app"));
