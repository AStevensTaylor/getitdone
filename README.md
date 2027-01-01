<img src="assets/icon.svg" width="64" height="64" alt="">

# GetItDone

A to-do list that checks your work. One small server holds your tasks and photos and serves the app, which you open in a browser or install on your phone's home screen.

- **Say it in your own words**: "clean the kitchen properly every Sunday evening" becomes a task with a due time, repeats, steps and the right check. Add a photo of how it looks now, and the steps are about what's in it. You see it all before it's saved.
- **One-off tasks**, with or without a due time. They stay on the list, overdue, until you deal with them.
- **Repeating tasks**: every day, weekday, week, two weeks or month. Finishing, skipping or missing one adds the next.
- **Start dates and times**: give a task a time it can't be done before, such as 06:00 for brushing your teeth by 09:00, or Monday for a report due on Friday. It waits under "Coming up" until then, each time it repeats.
- **Duplicating**: start a new task from any other, finished ones included, and change what's different before saving.
- **Photo checks**: a vision model on your own hardware decides whether your photo meets the standard you wrote.
- **Before and after checks**: take a photo before you start, and the finished photo is compared with it.
- **Being there**: a task can be finished by checking in at a place you've saved, such as the gym.
- **Tags, health data and timers**: or by tapping an NFC tag, by reaching a goal of steps, exercise or sleep, or by staying on it for a set time.
- **Steps**: "Break it down" splits a task into a checklist. With a before photo, or a finished photo that failed, the steps are about what's in the picture. Any step can ask for its own photo, which has to pass before the task can be finished.
- **Locked tasks**: a locked task can't be changed, skipped or deleted, only done, or put off as far as its limit. Unlocking takes 24 hours.
- **Several people**: everyone has their own list, and can give tasks to others.
- **Accountability partners**: someone who's told when you miss a locked task, and has to agree before it can be unlocked.
- **Taking turns**: a repeating task can go round a few people. Doing it passes it to the next.
- **What should I do now?** Say how long you've got and how you feel, and it picks one task and a first step.
- **Links**: web addresses in a task's title, notes and steps open when you click or tap them.
- **Works offline**: carry on without a connection, photos included. Changes go out when you're back.
- **Rewards**: spend the points you've earned on treats you set yourself, or offer some to others.
- **Hard to keep putting off**: tasks can keep reminding you until they're done, putting one off again asks what's in the way, and a weekly review shows what's stuck.
- **Your screen as proof**: apps for Linux, Windows, Mac and the terminal can capture it, for work done on a computer.
- **Scripts and AI agents** can use it too, as users of their own or as you.
- **Share to it**: send text from another app, or a picture on Android, and it becomes a task.
- **Reminders**: a notification when something is due, when you're given a task, or when a slow photo check finishes.

## Run it

You need Node 26 or later.

```sh
npm install
cp .env.example .env   # then edit it
npm start              # http://localhost:4100
```

That's for one person on one machine: there's no sign-in, and nothing else can connect.

## Use it from your phone, and with other people

The app is reached through [Tailscale Serve](https://tailscale.com/kb/1312/serve), so only devices on your tailnet can open it. Serve also provides the HTTPS that the camera, offline use and reminders need, and tells the app who is asking, so there are no passwords.

1. Turn on MagicDNS and HTTPS certificates in the Tailscale admin console.
2. Set `AUTH=tailscale` in `.env` and start the app.
3. On the same machine, run `sudo tailscale serve --bg 4100`. Don't use Funnel, which opens it to the internet.
4. Open the address it prints. On a phone, install it from Settings, then "Turn on reminders" at the bottom of the app.

People need their own Tailscale login with access to this machine. They show up in the app after opening it once. If you used the app without sign-in before, the first person to open it this way takes over those tasks.

The app trusts the name in the `Tailscale-User-Login` header, so it only listens on the machine itself. Other accounts and programs on that machine could still pretend to be someone.

### NixOS

The flake has a package and a module:

```nix
{
  imports = [getitdone.nixosModules.default];
  services.getitdone = {
    enable = true;
    visionUrl = "http://192.0.2.1:8080/v1";
    visionModel = "qwen4:35b-a3b";
    environmentFile = "/run/secrets/getitdone.env"; # VISION_API_KEY=...
  };
}
```

Data goes in `/var/lib/getitdone`. Then use Tailscale Serve as above. With Caddy and the caddy-tailscale plugin instead, the proxy has to set the headers:

```caddyfile
tailscale_auth
reverse_proxy 127.0.0.1:4100 {
  header_up Tailscale-User-Login {http.auth.user.tailscale_user}
  header_up Tailscale-User-Name {http.auth.user.tailscale_name}
}
```

Use `tailscale_user`, not `tailscale_login`, which leaves out the domain and so can be the same for two people.

## The Android app

`mobile/` is a native app for Android 9 and later. It does the same as the web app, and adds:

- **Reminders set on the phone**, which arrive on time without a push service.
- **Photos signed by the phone's secure hardware.** The key can't be copied off the phone, and the server checks with Google's certificates that it was made there, by your build of the app. Those photos are labelled "verified phone".
- **The volume keys take the photo** while the camera is open.
- **Fake locations are refused** when checking in.
- **It updates itself** from GitHub. See below.
- **A home screen widget** with your next tasks, what's left today and a button to add one. "Show task names on the widget" in Settings turns the names off.

On your phone, open the web app and choose "Download the Android app" under Settings, or get `GetItDone-android.apk` from the [releases page](https://github.com/AStevensTaylor/getitdone/releases/latest). Open the installed app and enter your server's `https://` address. The phone has to be on your tailnet.

For verified photos, tell the server which key the app is signed with. For the one from the releases page, that's:

```sh
ANDROID_APP_CERT=1b05744311b375ef4ecd9c7e8ebc48426cb6a35c80094b1b9d33fcf39483af9b
```

Without it, everything else still works.

Phones look for a new version every hour or so and download it over Wi-Fi. The first time, the app says it's ready, and "Update now" takes you to the Android setting that lets it install updates. After that, on Android 12 and later, updates go in by themselves when the app hasn't been used for 10 minutes. On older versions you confirm each one. Android only accepts an update signed with the same key. Versions before 0.4.0 look on your server instead: put the new APK there as `getitdone.apk` in `DATA_DIR` once, or install it by hand.

### Building it yourself

You can sign it with your own key instead. You need the Android SDK and JDK 17:

```sh
keytool -genkeypair -keystore ~/getitdone.p12 -storetype PKCS12 -alias getitdone -keyalg EC -groupname secp256r1 -validity 14000
cd mobile
npm install
npx expo prebuild --platform android
cd android
./gradlew :app:assembleRelease -Pandroid.injected.signing.store.file=$HOME/getitdone.p12 -Pandroid.injected.signing.key.alias=getitdone \
  -Pandroid.injected.signing.store.password=... -Pandroid.injected.signing.key.password=...
```

Keep the key and its password safe: without them, you can't update the app, only remove it and install it again.

Copy `app/build/outputs/apk/release/app-release.apk` to `getitdone.apk` in the server's `DATA_DIR`, or point `ANDROID_APP` at it, and the web app offers that one. Set `ANDROID_APP_CERT` to your certificate's SHA-256 fingerprint, which `keytool -list -v` prints. Yours doesn't take updates signed with another key, so either install new versions by hand, or change the address in `mobile/src/releases.ts` to a copy of this project that publishes your own.

News from other people, such as being given a task or asked to unlock one, comes when the app next syncs. With the app closed that's every 15 minutes at best, so the web app's reminders are quicker. If you use both on one phone, everything is announced twice.

## The desktop apps

`desktop/` has native apps for Linux (X11 and Wayland), Windows and Mac. They share their screens with the Android app, and add:

- **The screen as proof.** For work you do on the computer, press "Capture the screen", or pick a window or an area. It takes the screen that the app is on, and hides the app meanwhile. You see it before it's sent, and it's labelled "screenshot". On Wayland, your desktop asks what to share.
- **Reminders in the background.** Closing the window leaves the app running. "Open when I sign in" in Settings starts it with the computer.

Get them from the [releases page](https://github.com/AStevensTaylor/getitdone/releases/latest), then enter your server's address:

- **Linux**: `flatpak install --user GetItDone-linux-x64.flatpak`. On NixOS, use the flake's `desktop` package instead.
- **Windows** 10 or 11: run `GetItDone-windows-x64.exe`. Windows says it doesn't know the publisher: choose "More info", then "Run anyway".
- **Mac**, macOS 14 or later: unzip `GetItDone-mac.zip` and move the app to Applications. The first time, macOS refuses to open it: choose "Open Anyway" under Privacy & Security in System Settings. It also asks you to allow screen recording there, and asks again after each update, because the app isn't signed by a registered developer.

The Windows and Mac apps look for new versions on GitHub and ask before installing one. The Linux app opens the releases page.

What they don't do: there's no camera, and checking in at places, tags and health goals are finished on your phone. A task that only accepts photos taken in the app can't be finished with a screenshot. The Linux app is built on [React Native GTK](https://github.com/react-native-gtk/react-native-gtk), which is still an early version.

The web app can capture the screen too, in a desktop browser.

## In the terminal

The releases page also has `getitdone-cli` for each system, which needs nothing else, and `getitdone.mjs` for any computer with Node 22 or later. The flake has it as `cli`. On Linux and Mac, make a downloaded one executable with `chmod +x`, and name it as you like. If a Mac refuses to open it, run `xattr -d com.apple.quarantine` on it once.

```sh
getitdone connect https://todo.example.ts.net
getitdone                                       # what there is to do
getitdone plan "send the monthly report by Friday 5pm"
getitdone proof report --screen                 # capture the screen as proof, and wait for the check
getitdone proof kitchen photo.jpg               # or send a photo
getitdone --help
```

Capturing the screen on Linux uses a program you have: `spectacle`, `gnome-screenshot`, `grim`, `maim`, `scrot` or ImageMagick. Files are sent as they are, so a photo from a phone keeps its location. The other apps remove it.

## Sharing to the app

Choose GetItDone in another app's share menu. The Android app takes text or one picture, which becomes the photo of how it looks now, and starts planning. You check the plan before it's saved. The installed web app takes text only, on Android, and waits for you to choose "Plan it".

Links that start with `getitdone://` open a page in the Android app: `getitdone://add`, or `getitdone://task/` and a task's id. They can't change anything.

## Scripts and AI agents

Anything that can send HTTP requests can use the server. In the web app, choose "Connect an agent" in Settings to get an access token. The agent is then either a user of its own, which can be given tasks, give them, or be someone's accountability partner, or it acts as you. [docs/automation.md](docs/automation.md) has the API, with examples and text to give an agent.

## The vision model

Any server with an OpenAI-style chat API and an image-capable model works.

| Server | `VISION_URL` | `VISION_MODEL` |
|---|---|---|
| Strata | `http://<address>:<port>/v1` | the `model` that `/health` shows |
| Ollama | `http://localhost:11434/v1` | `qwen4:35b-a3b` |

Set `VISION_API_KEY` if the server needs a key. With Ollama, give the model room for two photos: `OLLAMA_CONTEXT_LENGTH=16384`.

Photos go only to that server. If it's off, they wait, and are checked within a minute of it coming back. A task then counts as done from when you sent the photo.

## How repeats work

- The next one shows straight away, but opens only once the last one's due time has passed, or at its own start if that's later.
- A daily or weekday task counts as missed 12 hours after it's due, others after 24 hours. Missed runs don't pile up.
- Steps carry over to the next one, unticked. Steps worked out from a photo don't, as they were about that day's mess.
- Editing a repeating task changes the ones after it too. Deleting it stops the repeats.

## Settings

You can lock every new task, limit how far tasks can be put off, make the photo checks lenient or strict, accept only photos taken in the app, choose how finely tasks are broken down and how often photos are asked for, and get reminders ahead of time.

A task keeps the lock, limit and strictness it was added with. Loosening the settings later only affects new tasks.

A locked task can still be put off as far as its limit, counted from when it was first due. One without a limit can't be put off while it's locked.

## Points and streaks

Each task has a size, from tiny (10 points) to huge (80). The model suggests one when it plans a task. Proof of any kind is worth half as much again. A task done after its first due time is worth half, so putting it off costs points.

A streak counts the days in a row on which you did something. A day with nothing due doesn't break it; a day you let something slip does. Repeating tasks show how many times in a row you've done them. Points stay when you delete a task, without a record of what it was.

## Rewards

Your points left to spend are at the top of the app. Tap them to open your shop: add rewards with a price and, if you like, a limit such as once a day. Buying one puts it in "Yours to use". If you haven't used it, you can return it within 10 minutes. Spending doesn't lower your total points or your streak, and points from before there was a shop count too.

A lower price or a looser limit starts 24 hours after you save it. Raising a price is immediate. That's a nudge, not a lock: you can still remove a reward and add it again.

A streak saver costs 150 points. If a day would end your streak, one is used by itself and the streak carries on. You can buy one a week and hold two. One bought after the day is over can't mend it.

You can also offer a reward to someone else, such as a child. They pay with their own points, you're told, and you mark it as given. Only you can change it; they can hide it.

Your accountability partner can help set up your own shop. Turn on "Let them set up my rewards too" under your partner in Settings, and your rewards show on their Rewards page, where they can add, change and remove them. You're told each time, and you can still change them yourself. They don't see your points or what you've bought.

Buying and returning need a connection.

## What to do now, and the calendar

"What should I do now?" picks one task that can be started now, going by when it's due, how big it is, the time and energy you have, and how often you've put it off. You can also say it in your own words, such as "20 minutes and I'm tired, not at home". The model chooses, from your own list only. If it doesn't answer within 20 seconds, or there's no connection, simple rules choose instead, and they don't read what you wrote. "Something else" doesn't offer that task again until you've left the question alone for two hours or restarted the app.

The calendar shows four weeks, a week at a time, with the coming runs of repeating tasks.

The Android app can show the phone's own calendar there too. It asks when you turn that on, and only reads. New tasks are then planned around it: when you give a day but no time, the due time is moved out of anything you're busy with. A time you give always stands. For this, the app sends the server when you're busy in the next 14 days, only as starts and ends and only while planning, and the server doesn't keep them. All-day events and those marked as free don't count. Android doesn't say which invitations you've declined, so those do.

## Putting things off

A task with "Keep reminding me until it's done" reminds you 3 hours and 1 hour before it's due, when it's due, every 15 minutes for the next hour, and then every hour for two days. It's quiet from 22:00 to 08:00 where you are, except within an hour of a task that's due in those hours. A photo that's waiting for its check pauses it. By default it's on for locked tasks only; you can change that in Settings.

When a task has been put off twice, the next time asks what's in the way and offers something that fits: breaking it down, making it smaller or dropping it. You can always put it off anyway. The server keeps your reasons after the task is deleted, but not what the task was.

The weekly review, under Progress, shows the last seven days, what you put off most and why, and one thing to try. It's worked out by simple rules, not by the model. A notification on Sunday at 18:00 says it's ready, unless you turn that off.

## Checking in at a place

Save places under Settings by moving a map under the pin, searching for an address, or using where you are. You need to be within 150 metres, plus up to 100 more when your device isn't sure where it is. The server keeps the places you save, and for each check-in only how far off you were. People you give a task to see the place's name, not where it is. A device can be made to lie about its location, so this keeps you honest rather than proving anything to others.

## Tags, health goals and timers

**NFC tags** are cheap stickers for the things your tasks are about, such as a pill box. Save one in the Android app under Settings by tapping and naming it. A task then asks you to tap it, from its card. Nothing is written to the tag. The server gets a hash of the tag's number, and people you give a task to see only its name. Whoever can hold a phone to the tag beforehand could make a copy of it.

**Health goals** are read from Health Connect on Android: steps, minutes of exercise, or sleep. Steps and exercise count from the start of the day the task is due, and for a repeating task only until that day ends. Sleep counts if it ended that day. Entries typed in by hand don't count, and time that two apps recorded counts once. Your phone adds it up and sends only the total. Steps count only from apps that Health Connect is set to use for its totals.

**Timers** work in both apps, also without a connection. Start one and it runs until you finish or stop it, even with the app closed, and you're told when the time is up. In the web app, that needs reminders turned on and a connection when you start. Stopping goes back to zero. The server refuses a finish that comes too early, but it goes by your device's clock, as you may have been offline, and it can't tell what you did meanwhile.

The Android app signs all three in the phone's secure hardware, and they're labelled "verified phone" like photos. Tags and health goals can be set up in the web app, but only finished in the Android app.

## Giving tasks to others

Pick a person under "For". They do the task; only you can change, lock or delete it. They can hand it back. Nobody else sees the task or its photos. A task with photos can't move to someone else.

## Accountability partners

Pick a partner for a task, or for all new ones under Settings. It can't be someone who does the task or gave it. Once the task is locked, they're told if a repeating one is missed, or if any other is a day overdue. Unlocking it then needs their agreement instead of 24 hours. Until they answer it stays locked, though it can always be done, and you can withdraw the request.

Partners see the title, due time, who it's for, whether it's locked and the points, under "People counting on you". They don't see notes, photos, steps or places. They can step down at any time, and unlocking takes 24 hours from then on. You can't change the partner of a locked task, and picking someone else in Settings, or nobody, doesn't change it either.

### Trusting a partner

Tick "I trust this partner" under your partner in Settings, and they can see how you're doing: your points, streaks and last 30 days, your open tasks and the last 50 that ended. That includes tasks other people gave you. They still don't see notes, photos, places or the names of steps.

It also holds you to them. Changing or removing them, or stopping trusting them, then needs their agreement. Until they answer they stay your partner, and you can withdraw the request. There's no time limit and no other way out in the app, so pick someone who'll answer. They can step down whenever they like.

An AI agent can be a trusted partner too: [connect one](docs/automation.md#an-agent-as-a-partner) as its own user. It can't be disconnected while someone trusts it, or while it's the partner for a locked task. Whoever holds its access token can agree in its name, so it only holds you to anything if that isn't you.

## Taking turns

Tick who takes turns when you add or edit a repeating task. It starts with the person under "For". Doing it passes the next one on. If it's missed or skipped, the next one is still theirs. Work that was done in time but arrives late still passes the turn on, unless they've started the next one or someone has done a later one.

Whoever is next is told, and the others see whose turn it is. Photos of earlier runs stay with whoever took them and the person who gave the task. Each person has their own count of times in a row. Someone who was given the task can stop taking turns when it's their turn, instead of handing it back.

## Working offline

After you've opened the app once, it opens without a connection. You can add, edit and finish tasks and take photos. The next run of a repeating task shows up once you're back online. Suggestions and "Break it down" need a connection.

What you did counts from when you did it, so finishing a task in time still counts if it's sent after the deadline. If the server refuses a change, the app says which one and why.

On Android and desktop Chrome, changes can go out after you've closed the app. On iPhones they go out the next time you open it.

## Where photos come from

Each photo is labelled "taken in the app", "screenshot" or "existing photo". Your device signs the label together with the photo, the time and the task, and the server refuses a photo that doesn't match its signature.

That shows a photo wasn't swapped or relabelled on the way. It isn't proof against someone determined: the label is what the app on the device says, a camera can be pointed at a screen, and screenshots are recognised by their name and size, so a renamed or cropped one may be labelled "existing photo". The Android app's verified photos go further: the label is made by the unchanged app on a phone whose system hasn't been tampered with. The label doesn't affect the check.

## Your data

Everything is in `data/` (`DATA_DIR`): one SQLite file and a folder of photos. Back up the whole folder with the server stopped. Photos are shrunk on your device before they're sent, which also removes their location. Deleting a task deletes its photos. `push-keys.json` identifies the server to push services; without it, everyone has to turn reminders on again.

Maps and address search come from OpenStreetMap, through your server, so it never sees your phone. It does see which areas the server asks for. Pictures of areas you've looked at are kept for 30 days in `map/`. `MAP_TILE_URL` and `MAP_SEARCH_URL` point the app elsewhere.

Reminders travel through your browser's push service (Google, Mozilla, Apple or Microsoft), encrypted so that it can't read them.

## Work on it

```sh
npm run dev     # restarts on changes
npm test
npm run check   # types
```

`server/schedule.ts` works out due dates, `store.ts` keeps the data, `checker.ts` runs the photo queue, `vision.ts` talks to the model, `now.ts` picks what to do now, `busy.ts` plans around a calendar, `identity.ts` tells who is asking, `notify.ts` sends reminders and `app.ts` is the API. The client is plain JavaScript in `public/`, with no build step. The Android app in `mobile/` is React Native with Expo, and its Kotlin modules are `device-key`, which signs the photos, `proofs`, which reads tags and health data, `incoming`, which takes what's shared, `volume-keys`, which lets the volume keys take photos, and `widget`, which draws the home screen widget. In the web app, `outbox.js` holds changes until the server has them, and `sw.js` makes it work offline.

The desktop apps are React Native too, for GTK, Windows and Mac. `desktop/prepare.js` puts together what one is made of: the screens from `mobile/src`, the desktop's own versions of some in `overlay/`, and `shims/` for Expo's packages. Each system's native code does the same few things, listed in `NativeHost.ts`. `desktop/cli/getitdone.js` is the terminal app. GitHub Actions builds them all, and has each one send its screen as proof. The Android app is built there too.

To release them all, give `desktop/package.json` and `mobile/app.json` the same new `version`, raise `versionCode` in the second, and push a tag with that number, such as `v0.4.0`. The Android app is signed in the last step, with two secrets of the `release` environment: `ANDROID_KEY`, the `.p12` file in base64 with its key named `getitdone`, and `ANDROID_KEY_PASSWORD`. Only let `v*` tags use that environment.
