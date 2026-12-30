// Presses a button of the app by its name, as a screen reader would find it.

import AppKit

func value(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
  var out: CFTypeRef?
  return AXUIElementCopyAttributeValue(element, name as CFString, &out) == .success ? out : nil
}

var seen: [String] = []
func find(_ element: AXUIElement, _ name: String) -> AXUIElement? {
  let role = value(element, kAXRoleAttribute) as? String ?? "?"
  let names = [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute].compactMap { value(element, $0) as? String }
  seen.append("\(role) \(names)")
  if names.contains(name) { return element }
  for child in value(element, kAXChildrenAttribute) as? [AXUIElement] ?? [] {
    if let found = find(child, name) { return found }
  }
  return nil
}

let name = CommandLine.arguments[1]
guard AXIsProcessTrusted() else { fatalError("Not allowed to use other apps") }
guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: "app.getitdone.desktop").first else { fatalError("The app isn't running") }
guard let button = find(AXUIElementCreateApplication(app.processIdentifier), name) else {
  print(seen.joined(separator: "\n"))
  fatalError("There's no '\(name)'")
}
var at = CGPoint.zero, size = CGSize.zero
AXValueGetValue(value(button, kAXPositionAttribute) as! AXValue, .cgPoint, &at)
AXValueGetValue(value(button, kAXSizeAttribute) as! AXValue, .cgSize, &size)
let middle = CGPoint(x: at.x + size.width / 2, y: at.y + size.height / 2)
for kind in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
  CGEvent(mouseEventSource: nil, mouseType: kind, mouseCursorPosition: middle, mouseButton: .left)?.post(tap: .cghidEventTap)
  usleep(150_000)
}
print("Pressed \(name) at \(middle)")
