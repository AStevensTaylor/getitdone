// React Native, with the few parts replaced that aren't on every desktop. Only the app's own files get this one.
// It hands on the rest untouched, as loading all of React Native's parts at once sets off its warnings.

module.exports = Object.create(require("react-native"), {
  Alert: { get: () => require("../src/layers").Alert },
  TextInput: { get: () => require("./text-input").TextInput },
  /** There's no pulling down with a mouse. The list looks for changes by itself. */
  RefreshControl: { value: () => null },
  /** Moves a screen reader to something on phones. */
  AccessibilityInfo: { value: { sendAccessibilityEvent() {} } },
});
