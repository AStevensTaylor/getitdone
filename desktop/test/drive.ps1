# Presses a button of the app by its name, as a screen reader would find it, or takes a picture of the screen.
param([string]$Press, [string]$Look)
$ErrorActionPreference = "Stop"
if ($Look) {
  Add-Type -AssemblyName System.Drawing, System.Windows.Forms
  $area = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $picture = New-Object System.Drawing.Bitmap $area.Width, $area.Height
  [System.Drawing.Graphics]::FromImage($picture).CopyFromScreen($area.Location, [System.Drawing.Point]::Empty, $area.Size)
  $picture.Save($Look)
  exit
}
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -Namespace Win -Name Mouse -MemberDefinition @"
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
"@
[Win.Mouse]::SetProcessDPIAware() | Out-Null
$A = [System.Windows.Automation.AutomationElement]
$byName = { param($n) New-Object System.Windows.Automation.PropertyCondition $A::NameProperty, $n }
$window = $A::RootElement.FindFirst("Children", (& $byName "GetItDone"))
if (-not $window) { throw "The app has no window" }
$all = $window.FindAll("Descendants", [System.Windows.Automation.Condition]::TrueCondition)
$button = $all | Where-Object { $_.Current.Name -eq $Press } | Select-Object -First 1
if (-not $button) {
  $all | ForEach-Object { Write-Host $_.Current.ControlType.ProgrammaticName $_.Current.Name }
  throw "There's no '$Press'"
}
$r = $button.Current.BoundingRectangle
[Win.Mouse]::SetCursorPos([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2)) | Out-Null
Start-Sleep -Milliseconds 300
[Win.Mouse]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 100
[Win.Mouse]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
Write-Host "Pressed $Press"
