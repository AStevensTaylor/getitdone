{
  config,
  lib,
  pkgs,
  ...
}: let
  cfg = config.services.getitdone;
  inherit (lib) mkOption types;
in {
  options.services.getitdone = {
    enable = lib.mkEnableOption "GetItDone, a to-do list that checks your work";
    package = mkOption {
      type = types.package;
      default = pkgs.callPackage ./package.nix {};
      defaultText = "GetItDone from this flake";
      description = "The package to run.";
    };
    port = mkOption {
      type = types.port;
      default = 4100;
      description = "Port on 127.0.0.1. The app never listens on any other address.";
    };
    auth = mkOption {
      type = types.enum ["local" "tailscale"];
      default = "tailscale";
      description = ''
        "tailscale": people are known by the Tailscale-User-Login and Tailscale-User-Name headers, which the proxy in
        front must set itself and never pass on from the client. "local": one person, on this machine, without sign-in.
      '';
    };
    visionUrl = mkOption {
      type = types.str;
      default = "http://localhost:11434/v1";
      description = "Address of a server with an OpenAI-style API.";
    };
    visionModel = mkOption {
      type = types.str;
      default = "qwen4:35b-a3b";
      description = "Name of the vision model there.";
    };
    environmentFile = mkOption {
      type = types.nullOr types.path;
      default = null;
      description = "File with VISION_API_KEY=..., kept out of the Nix store.";
    };
    settings = mkOption {
      type = types.attrsOf types.str;
      default = {};
      example = {VISION_EFFORT = "none";};
      description = "Other settings from .env.example.";
    };
  };

  config = lib.mkIf cfg.enable {
    users.users.getitdone = {
      isSystemUser = true;
      group = "getitdone";
    };
    users.groups.getitdone = {};

    systemd.services.getitdone = {
      description = "GetItDone to-do list";
      wantedBy = ["multi-user.target"];
      wants = ["network-online.target"];
      after = ["network-online.target"];
      environment =
        {
          PORT = toString cfg.port;
          AUTH = cfg.auth;
          VISION_URL = cfg.visionUrl;
          VISION_MODEL = cfg.visionModel;
        }
        // cfg.settings
        // {DATA_DIR = "/var/lib/getitdone";};
      serviceConfig = {
        ExecStart = lib.getExe cfg.package;
        EnvironmentFile = lib.optional (cfg.environmentFile != null) cfg.environmentFile;
        User = "getitdone";
        Group = "getitdone";
        StateDirectory = "getitdone";
        StateDirectoryMode = "0700";
        UMask = "0077";
        Restart = "on-failure";
        RestartSec = 5;
        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectControlGroups = true;
        NoNewPrivileges = true;
        RestrictSUIDSGID = true;
        CapabilityBoundingSet = [""];
        RestrictAddressFamilies = ["AF_INET" "AF_INET6" "AF_UNIX"];
      };
    };
  };
}
