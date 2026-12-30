; Makes GetItDone-windows-x64.exe out of the built app: iscc /DVersion=1.2.3 installer.iss
#ifndef Version
  #define Version "0.1.0"
#endif

[Setup]
AppId=app.getitdone.desktop
AppName=GetItDone
AppVersion={#Version}
AppPublisher=GetItDone
AppPublisherURL=https://github.com/AStevensTaylor/getitdone
DefaultDirName={localappdata}\Programs\GetItDone
DisableDirPage=yes
DisableProgramGroupPage=yes
; Only for this person, so it needs no administrator, and can update itself
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.18362
CloseApplications=yes
SetupIconFile=GetItDone\GetItDone.ico
UninstallDisplayIcon={app}\GetItDone.exe
OutputDir=..\dist
OutputBaseFilename=GetItDone-windows-x64
Compression=lzma2
SolidCompression=yes
WizardStyle=modern

[Code]
const
  Running = 'GetItDone-app.getitdone.desktop';

{ An update starts while the app is still closing. One that's open in the background is closed: it saves as it goes. }
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  I, Code: Integer;
begin
  Result := '';
  for I := 1 to 100 do
  begin
    if not CheckForMutexes(Running) then
      exit;
    if (I = 50) or ((I = 1) and not WizardSilent) then
      Exec(ExpandConstant('{cmd}'), '/c taskkill /f /im GetItDone.exe', '', SW_HIDE, ewWaitUntilTerminated, Code);
    Sleep(200);
  end;
  Result := 'GetItDone is still open. Quit it from its icon next to the clock, and try again.';
end;

[InstallDelete]
Type: filesandordirs; Name: "{app}\Bundle"

[Files]
Source: "x64\Release\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion; Excludes: "*.pdb,*.lib,*.exp,*.ilk,*.iobj,*.ipdb,*.winmd,*.map,*.log,sourcemaps\*,*.tlog"

[Icons]
Name: "{userprograms}\GetItDone"; Filename: "{app}\GetItDone.exe"

[Run]
Filename: "{app}\GetItDone.exe"; Description: "Open GetItDone"; Flags: nowait postinstall skipifsilent
Filename: "{app}\GetItDone.exe"; Flags: nowait; Check: WizardSilent

[UninstallRun]
Filename: "{cmd}"; Parameters: "/c taskkill /f /im GetItDone.exe"; Flags: runhidden; RunOnceId: "StopApp"

[UninstallDelete]
Type: filesandordirs; Name: "{localappdata}\GetItDone\update"

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueName: "GetItDone"; Flags: uninsdeletevalue dontcreatekey noerror
