{
  description = "GetItDone: a to-do list that checks your work";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = {
    self,
    nixpkgs,
  }: let
    inherit (nixpkgs) lib;
    eachSystem = f: lib.genAttrs ["x86_64-linux" "aarch64-linux"] (system: f nixpkgs.legacyPackages.${system});
  in {
    packages = eachSystem (pkgs: {
      default = pkgs.callPackage ./nix/package.nix {};
      desktop = pkgs.callPackage ./nix/desktop.nix {};
      cli = pkgs.callPackage ./nix/cli.nix {};
    });
    nixosModules.default = ./nix/module.nix;
    devShells = eachSystem (pkgs: {default = pkgs.mkShellNoCC {packages = [pkgs.nodejs_26];};});
    checks = eachSystem (pkgs: {
      package = self.packages.${pkgs.stdenv.hostPlatform.system}.default;
    });
  };
}
