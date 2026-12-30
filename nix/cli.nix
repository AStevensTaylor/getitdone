{
  lib,
  stdenvNoCC,
  esbuild,
  makeWrapper,
  nodejs_26,
}: let
  root = ../desktop;
  version = (lib.importJSON (root + "/package.json")).version;
in
  stdenvNoCC.mkDerivation {
    pname = "getitdone-cli";
    inherit version;

    src = lib.fileset.toSource {
      inherit root;
      fileset = lib.fileset.unions [(root + "/cli/getitdone.js") (root + "/address.js")];
    };

    nativeBuildInputs = [esbuild makeWrapper];

    # The same as desktop/cli/build.js
    buildPhase = ''
      runHook preBuild
      esbuild cli/getitdone.js --bundle --platform=node --target=node22 --format=esm --outfile=getitdone.mjs \
        '--define:process.env.GETITDONE_VERSION="${version}"'
      runHook postBuild
    '';

    # The server has the name getitdone
    installPhase = ''
      runHook preInstall
      install -Dm644 getitdone.mjs -t $out/share/getitdone-cli
      makeWrapper ${lib.getExe nodejs_26} $out/bin/getitdone-cli --add-flags $out/share/getitdone-cli/getitdone.mjs
      runHook postInstall
    '';

    meta = {
      description = "GetItDone in the terminal";
      mainProgram = "getitdone-cli";
      platforms = lib.platforms.unix;
    };
  }
