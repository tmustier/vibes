// Turns on a macOS privacy permission (Accessibility, Screen & System Audio Recording, Full Disk
// Access) for an app, by driving System Settings with the Accessibility API, then checks that the
// switch is on. Run it from a terminal that already has Accessibility: it uses that access.
//
//   privacy grant accessibility|screen-recording|full-disk-access <app or tool path>
//   privacy status accessibility|screen-recording|full-disk-access <app or tool path>
//
// Exit codes: 0 on, 1 failed or off, 2 usage, 3 this terminal has no Accessibility.
// English System Settings only: it matches button names.
import AppKit
import ApplicationServices

let panes = [
	"accessibility": "Privacy_Accessibility",
	"screen-recording": "Privacy_ScreenCapture",
	"full-disk-access": "Privacy_AllFiles",
]

let debug = ProcessInfo.processInfo.environment["PRIVACY_DEBUG"] != nil
func trace(_ message: String) { if debug { print("[\(Date().timeIntervalSince1970)] \(message)") } }
func fail(_ message: String, _ code: Int32 = 1) -> Never {
	FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
	exit(code)
}

let args = CommandLine.arguments
guard args.count == 4, ["grant", "status"].contains(args[1]), let pane = panes[args[2]] else {
	fail("usage: privacy grant|status \(panes.keys.sorted().joined(separator: "|")) <app or tool path>", 2)
}
let action = args[1], service = args[2]
let path = URL(fileURLWithPath: (args[3] as NSString).expandingTildeInPath).standardizedFileURL.path
guard FileManager.default.fileExists(atPath: path) else { fail("no such app or tool: \(path)", 2) }
// The list shows an app by its display name and a tool by its file name.
let name = path.hasSuffix(".app")
	? (Bundle(path: path)?.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String
		?? Bundle(path: path)?.object(forInfoDictionaryKey: "CFBundleName") as? String
		?? URL(fileURLWithPath: path).deletingPathExtension().lastPathComponent)
	: URL(fileURLWithPath: path).lastPathComponent

setvbuf(stdout, nil, _IOLBF, 0)
guard AXIsProcessTrusted() else {
	fail("This terminal has no Accessibility, so it can't use System Settings. Turn it on in System Settings → Privacy & Security → Accessibility first.", 3)
}

func attr(_ e: AXUIElement, _ a: String) -> AnyObject? {
	var v: AnyObject?
	return AXUIElementCopyAttributeValue(e, a as CFString, &v) == .success ? v : nil
}
func children(_ e: AXUIElement) -> [AXUIElement] { attr(e, "AXChildren") as? [AXUIElement] ?? [] }
func find(_ root: AXUIElement, depth: Int = 0, _ match: (AXUIElement) -> Bool) -> AXUIElement? {
	if match(root) { return root }
	if depth > 40 { return nil }
	for c in children(root) { if let hit = find(c, depth: depth + 1, match) { return hit } }
	return nil
}
func role(_ e: AXUIElement) -> String { attr(e, "AXRole") as? String ?? "" }
func press(_ e: AXUIElement) -> Bool { AXUIElementPerformAction(e, "AXPress" as CFString) == .success }
func wait(_ seconds: Double, until done: () -> Bool) -> Bool {
	let end = Date().addingTimeInterval(seconds)
	while Date() < end { if done() { return true }; usleep(250_000) }
	return done()
}

func app(_ bundle: String) -> AXUIElement? {
	NSRunningApplication.runningApplications(withBundleIdentifier: bundle).last.map { AXUIElementCreateApplication($0.processIdentifier) }
}
func windows(_ bundle: String) -> [AXUIElement] { app(bundle).flatMap { attr($0, "AXWindows") as? [AXUIElement] } ?? [] }
let settingsID = "com.apple.systempreferences"

func openPane() {
	let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?\(pane)")!
	NSWorkspace.shared.open(url)
	_ = wait(15) { toggle() != nil || addButton() != nil }
}
func toggle() -> AXUIElement? {
	for w in windows(settingsID) {
		if let t = find(w, { attr($0, "AXIdentifier") as? String == "\(name)_Toggle" }) { return t }
	}
	return nil
}
func isOn() -> Bool { toggle().flatMap { attr($0, "AXValue") as? Int } == 1 }
func addButton() -> AXUIElement? {
	for w in windows(settingsID) {
		if let b = find(w, { role($0) == "AXButton" && attr($0, "AXDescription") as? String == "Add" }) { return b }
	}
	return nil
}

// macOS asks for the Mac password (or Touch ID) for some switches; only the user can answer.
// agent-default (not a user rule): 2026-12-21. Wait up to five minutes for them.
func passwordAsked() -> Bool {
	!windows("com.apple.SecurityAgent").isEmpty || windows(settingsID).contains { w in
		find(w, { attr($0, "AXSubrole") as? String == "AXSecureTextField" }) != nil
	}
}
func waitForPassword(_ appear: Double = 2) {
	let asking = passwordAsked
	guard wait(appear, until: asking) else { return }
	print("macOS is asking for the Mac password (or Touch ID). Waiting for you to answer it.")
	_ = wait(300) { !asking() }
}
// Turning some permissions on offers to quit and reopen the app. Quitting the terminal would end the
// session running this, so choose Later; the change applies the next time the app opens.
var choseLater = false
func answerReopen() {
	for w in windows(settingsID) {
		if let later = find(w, { role($0) == "AXButton" && attr($0, "AXTitle") as? String == "Later" }), press(later) {
			choseLater = true
		}
	}
}

// Keyboard input for the file picker, which runs in its own process.
let source = CGEventSource(stateID: .hidSystemState)
// Keys go to the app in front. Only send them while System Settings is in front, so they can never
// land in the terminal running this.
func settingsInFront() -> Bool { NSWorkspace.shared.frontmostApplication?.bundleIdentifier == settingsID }
var keysBlocked = false
func send(_ e: CGEvent) {
	guard settingsInFront() else { keysBlocked = true; return }
	e.post(tap: .cghidEventTap)
}
// Modifier keys are pressed and released as real keys too: the picker ignores a flag on its own.
func key(_ code: CGKeyCode, _ flags: CGEventFlags = []) {
	let modifiers: [(CGEventFlags, CGKeyCode)] = [(.maskCommand, 55), (.maskShift, 56)].filter { flags.contains($0.0) }
	var held: CGEventFlags = []
	for (flag, mod) in modifiers {
		held.insert(flag)
		let e = CGEvent(keyboardEventSource: source, virtualKey: mod, keyDown: true)!
		e.flags = held; send(e); usleep(30_000)
	}
	for down in [true, false] {
		let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)!
		e.flags = held
		send(e)
		usleep(30_000)
	}
	for (flag, mod) in modifiers.reversed() {
		held.remove(flag)
		let e = CGEvent(keyboardEventSource: source, virtualKey: mod, keyDown: false)!
		e.flags = held; send(e); usleep(30_000)
	}
}
func type(_ text: String) {
	for unit in text.utf16 {
		var u = unit
		for down in [true, false] {
			let e = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)!
			e.keyboardSetUnicodeString(stringLength: 1, unicodeString: &u)
			send(e)
		}
		usleep(15_000)
	}
}
// The file picker shows inside System Settings as a dialog with its own Open button.
func panel() -> AXUIElement? { windows(settingsID).first { attr($0, "AXIdentifier") as? String == "open-panel" } }
func pickerOpen() -> Bool { panel() != nil }

func addToList() -> Bool {
	guard let add = addButton(), press(add) else { trace("no Add button"); return false }
	trace("pressed Add")
	// Adding asks for the Mac password first (to unlock the list), then opens the picker.
	guard wait(10, until: { pickerOpen() || passwordAsked() }) else { return false }
	waitForPassword(0)
	guard wait(10, until: pickerOpen) else { return false }
	trace("picker open")
	// Bring System Settings to the front (open works where activating it from here wouldn't),
	// and focus the picker.
	let opener = Process()
	opener.executableURL = URL(fileURLWithPath: "/usr/bin/open")
	opener.arguments = ["-b", settingsID]
	try? opener.run(); opener.waitUntilExit()
	_ = wait(3, until: settingsInFront)
	trace("System Settings in front: \(settingsInFront())")
	if let p = panel(), let settings = app(settingsID) {
		AXUIElementPerformAction(p, "AXRaise" as CFString)
		AXUIElementSetAttributeValue(p, "AXMain" as CFString, kCFBooleanTrue)
		AXUIElementSetAttributeValue(settings, "AXFocusedWindow" as CFString, p)
	}
	usleep(500_000)
	trace("focused window: \(app(settingsID).flatMap { attr($0, "AXFocusedWindow") }.flatMap { attr($0 as! AXUIElement, "AXIdentifier") } ?? "none" as AnyObject)")
	key(5, [.maskCommand, .maskShift])  // ⌘⇧G: go to a path
	usleep(700_000)
	type(path)
	usleep(400_000)
	key(36)  // Return: go there and select it
	usleep(1_000_000)
	// Typed keys can go astray; if nothing is selected, select the item in the list by name.
	let shown = path.hasSuffix(".app") ? URL(fileURLWithPath: path).deletingPathExtension().lastPathComponent : URL(fileURLWithPath: path).lastPathComponent
	func openButton() -> AXUIElement? { panel().flatMap { p in find(p, { attr($0, "AXIdentifier") as? String == "OKButton" }) } }
	func openEnabled() -> Bool { openButton().flatMap { attr($0, "AXEnabled") as? Bool } == true }
	trace("typed the path; Open enabled: \(openEnabled())")
	if !openEnabled(), let p = panel(), let label = find(p, { role($0) == "AXTextField" && attr($0, "AXValue") as? String == shown }) {
		// Select the item's row in the list it sits in, which enables Open.
		var chain: [AXUIElement] = [label]
		while let up = attr(chain.last!, "AXParent"), chain.count < 8 { chain.append(up as! AXUIElement) }
		trace("ancestors: " + chain.map { role($0) }.joined(separator: " < "))
		if let listIndex = chain.firstIndex(where: { ["AXList", "AXOutline", "AXTable"].contains(role($0)) }), listIndex > 0 {
			let row = chain[listIndex - 1]
			let r1 = AXUIElementSetAttributeValue(chain[listIndex], "AXSelectedChildren" as CFString, [row] as CFArray)
			let r2 = AXUIElementSetAttributeValue(row, "AXSelected" as CFString, kCFBooleanTrue)
			_ = wait(3, until: openEnabled)
			trace("selected \(shown) (\(r1.rawValue), \(r2.rawValue)); Open enabled: \(openEnabled())")
		}
	}
	if let open = panel().flatMap({ p in find(p, { attr($0, "AXIdentifier") as? String == "OKButton" }) }) { _ = press(open) }
	if !wait(5, until: { !pickerOpen() }) {
		if let cancel = panel().flatMap({ p in find(p, { attr($0, "AXIdentifier") as? String == "CancelButton" }) }) { _ = press(cancel) }
		return false
	}
	return true
}

openPane()
if action == "status" {
	print("\(name): \(service) is \(isOn() ? "on" : toggle() == nil ? "not in the list" : "off")")
	exit(isOn() ? 0 : 1)
}
if isOn() { print("\(name): \(service) is already on"); exit(0) }
if toggle() == nil {
	guard addToList() else { fail("Couldn't add \(name) with the file picker in System Settings.") }
	waitForPassword()
	_ = wait(10) { toggle() != nil }
}
if let t = toggle(), !isOn() {
	_ = press(t)
	waitForPassword()
}
_ = wait(5, until: isOn)
_ = wait(3) { answerReopen(); return choseLater }
if !isOn() { fail("\(name): \(service) is still off (\(toggle() == nil ? "not in the list" : "switch off")).") }
print("\(name): \(service) is on" + (choseLater ? ". macOS offered to quit and reopen it, so I chose Later: it applies the next time \(name) opens." : ""))
