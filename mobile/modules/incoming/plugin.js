// Everything that comes in from outside goes to IncomingActivity: what's shared, and getitdone:// links.
const { withAndroidManifest } = require("expo/config-plugins");

const DEFAULT = "android.intent.category.DEFAULT";
const filter = (action, categories, data) => ({
  action: [{ $: { "android:name": `android.intent.action.${action}` } }],
  category: categories.map((name) => ({ $: { "android:name": name } })),
  data: [{ $: data }],
});

module.exports = (config) =>
  withAndroidManifest(config, (c) => {
    const app = c.modResults.manifest.application[0];
    const name = "app.getitdone.incoming.IncomingActivity";
    const isLink = (f) => f.data?.some((d) => d.$["android:scheme"] === c.scheme);
    // Expo gives the links to the main activity, which would see an old one again when Android restores it
    for (const a of app.activity) a["intent-filter"] = a["intent-filter"]?.filter((f) => !isLink(f));
    app.activity = app.activity.filter((a) => a.$["android:name"] !== name);
    app.activity.push({
      $: {
        "android:name": name,
        "android:exported": "true",
        "android:label": "@string/app_name",
        "android:theme": "@android:style/Theme.Translucent.NoTitleBar",
        "android:excludeFromRecents": "true",
        "android:taskAffinity": "",
        // Turning the phone doesn't start the copying again
        "android:configChanges": "keyboard|keyboardHidden|orientation|screenSize|screenLayout|uiMode|smallestScreenSize|fontScale|density|locale|layoutDirection",
      },
      "intent-filter": [
        filter("SEND", [DEFAULT], { "android:mimeType": "text/plain" }),
        filter("SEND", [DEFAULT], { "android:mimeType": "image/*" }),
        filter("VIEW", [DEFAULT, "android.intent.category.BROWSABLE"], { "android:scheme": c.scheme }),
      ],
    });
    return c;
  });
