{
  lib,
  buildNpmPackage,
  importNpmLock,
  makeWrapper,
  nodejs_26,
}: let
  root = ../.;
in
  buildNpmPackage {
    pname = "getitdone";
    version = (lib.importJSON ../package.json).version;

    # Named one by one, so that data and secrets lying around in a checkout never end up in the store
    src = lib.fileset.toSource {
      inherit root;
      fileset = lib.fileset.unions [
        ../package.json
        ../package-lock.json
        ../tsconfig.json
        ../server
        ../public
        ../assets
        ../test
        # A test checks that it names every route
        ../docs
        # Tests compare these with their counterparts
        ../mobile/src/nag.ts
        ../mobile/src/choose.ts
        ../mobile/src/links.ts
        # Another runs the terminal app
        ../desktop/address.js
        ../desktop/cli
        ../desktop/package.json
      ];
    };

    nodejs = nodejs_26;
    # Uses the hashes in package-lock.json, so there's none to update here
    npmDeps = importNpmLock {npmRoot = root;};
    npmConfigHook = importNpmLock.npmConfigHook;
    nativeBuildInputs = [makeWrapper];

    # Node runs the TypeScript as it is
    dontNpmBuild = true;
    doCheck = true;
    checkPhase = ''
      runHook preCheck
      npm run check
      npm test
      runHook postCheck
    '';

    installPhase = ''
      runHook preInstall
      npm prune --omit=dev --offline --ignore-scripts
      mkdir -p $out/share/getitdone
      cp -r package.json server public assets node_modules $out/share/getitdone/
      makeWrapper ${lib.getExe nodejs_26} $out/bin/getitdone --add-flags $out/share/getitdone/server/main.ts
      runHook postInstall
    '';

    meta = {
      description = "To-do list that checks your work with a local vision model";
      mainProgram = "getitdone";
      platforms = lib.platforms.linux;
    };
  }
