{
  lib,
  clangStdenv,
  cairo,
  cmake,
  fetchurl,
  gdk-pixbuf,
  git,
  glycin-loaders,
  gtk4,
  harfbuzz,
  icu,
  importNpmLock,
  libadwaita,
  libglycin,
  libglycin-gtk4,
  libportal,
  libportal-gtk4,
  libsoup_3,
  libsysprof-capture,
  libx11,
  ninja,
  nodejs_26,
  openssl,
  pango,
  perl,
  pkg-config,
  python3,
  wayland,
  wayland-protocols,
  wayland-scanner,
  wrapGAppsHook4,
}: let
  root = ../.;
  linux = ../desktop/linux;
  # What React Native GTK otherwise downloads while it builds: its host/cmake/third-party-archives.json
  archives = lib.mapAttrs (name: archive: fetchurl (archive // {name = "${name}.tar.gz";})) (lib.importJSON ./react-native-gtk.json);
in
  clangStdenv.mkDerivation (finalAttrs: {
    pname = "getitdone-desktop";
    version = (lib.importJSON ../desktop/package.json).version;

    src = lib.fileset.toSource {
      inherit root;
      fileset = lib.fileset.unions [
        ../assets/icon.svg
        ../mobile/src
        ../desktop/overlay
        ../desktop/shims
        ../desktop/NativeHost.ts
        ../desktop/bytes.ts
        ../desktop/dates.ts
        ../desktop/host.ts
        ../desktop/main.tsx
        ../desktop/metro.js
        ../desktop/package.json
        ../desktop/prepare.js
        (lib.fileset.unions [
          (linux + "/app.json")
          (linux + "/index.js")
          (linux + "/metainfo.xml")
          (linux + "/metro.config.js")
          (linux + "/package.json")
          (linux + "/package-lock.json")
          (linux + "/tsconfig.json")
          (linux + "/packages/host/gtk")
          (linux + "/packages/host/package.json")
          (linux + "/packages/host/react-native.config.js")
        ])
      ];
    };
    sourceRoot = "${finalAttrs.src.name}/desktop/linux";
    prePatch = "chmod -R u+w ../..";
    postPatch = "node ../prepare.js linux";

    npmDeps = importNpmLock {npmRoot = linux;};
    nativeBuildInputs = [cmake git importNpmLock.npmConfigHook ninja nodejs_26 perl pkg-config python3 wayland-scanner wrapGAppsHook4];
    buildInputs = [cairo gdk-pixbuf glycin-loaders gtk4 harfbuzz icu libadwaita libglycin libglycin-gtk4 libportal libportal-gtk4 libsoup_3 libsysprof-capture libx11 openssl pango wayland wayland-protocols];

    # Its libraries don't compile with it
    hardeningDisable = ["fortify" "fortify3"];

    # The project to build is in node_modules, which is there only after configuring
    dontUseCmakeConfigure = true;
    buildPhase = ''
      runHook preBuild
      # npm's was made before prepare.js filled it
      rm -rf node_modules/getitdone-host
      ln -s ../packages/host node_modules/getitdone-host
      mkdir downloads
      ${lib.concatStrings (lib.mapAttrsToList (name: file: "ln -s ${file} downloads/${name}.tar.gz\n") archives)}
      cmake -S node_modules/@react-native-gtk/gtk/host/app -B build/gtk -G Ninja \
        -DRNGTK_APP_DIR=$PWD -DRNGTK_DOWNLOADS_DIR=$PWD/downloads \
        -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=$out -DCMAKE_INSTALL_RPATH_USE_LINK_PATH=ON
      cmake --build build/gtk -j$NIX_BUILD_CORES
      runHook postBuild
    '';
    installPhase = ''
      runHook preInstall
      cmake --install build/gtk
      runHook postInstall
    '';

    # What decodes its pictures, and the name that starts it at sign-in, which outlives an update
    preFixup = ''
      gappsWrapperArgs+=(--prefix XDG_DATA_DIRS : ${glycin-loaders}/share --set-default GETITDONE_COMMAND GetItDone)
    '';

    meta = {
      description = "GetItDone for the desktop";
      mainProgram = "GetItDone";
      platforms = ["x86_64-linux" "aarch64-linux"];
    };
  })
