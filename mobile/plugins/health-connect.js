// Health Connect only gives data to an app that can say why it wants it. Up to Android 13 its own app asks with one
// intent, and from 14 the system asks with another, which only the system may send.

const { withAndroidManifest, AndroidConfig } = require("expo/config-plugins");

const ACTIVITY = "app.getitdone.proofs.PrivacyActivity";
const ALIAS = "app.getitdone.ViewHealthPrivacy";

module.exports = (config) =>
  withAndroidManifest(config, (c) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(c.modResults);
    const others = (list, name) => (list ?? []).filter((x) => x.$["android:name"] !== name);
    const action = (name) => ({ $: { "android:name": name } });
    app.activity = [
      ...others(app.activity, ACTIVITY),
      {
        $: { "android:name": ACTIVITY, "android:exported": "true", "android:excludeFromRecents": "true", "android:theme": "@android:style/Theme.DeviceDefault.Light.Dialog.NoActionBar" },
        "intent-filter": [{ action: [action("androidx.health.ACTION_SHOW_PERMISSIONS_RATIONALE")] }],
      },
    ];
    app["activity-alias"] = [
      ...others(app["activity-alias"], ALIAS),
      {
        $: { "android:name": ALIAS, "android:targetActivity": ACTIVITY, "android:exported": "true", "android:permission": "android.permission.START_VIEW_PERMISSION_USAGE" },
        "intent-filter": [{ action: [action("android.intent.action.VIEW_PERMISSION_USAGE")], category: [action("android.intent.category.HEALTH_PERMISSIONS")] }],
      },
    ];
    return c;
  });
