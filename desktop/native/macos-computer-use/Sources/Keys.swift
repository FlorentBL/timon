// Key names: the same grammar and the same refusals as parseKeys() in desktop/src/computer-use-input.ts.
import Carbon.HIToolbox
import CoreGraphics
import Foundation

enum Modifier: String { case ctrl, alt, shift, meta }

private let modifierAliases: [String: Modifier] = [
  "ctrl": .ctrl, "control": .ctrl, "alt": .alt, "option": .alt, "opt": .alt, "shift": .shift,
  "cmd": .meta, "command": .meta, "meta": .meta, "super": .meta, "win": .meta, "windows": .meta,
]

private let keyAliases: [String: String] = [
  "return": "enter", "esc": "escape", "del": "delete", "bksp": "backspace", " ": "space",
  "pgup": "pageup", "page_up": "pageup", "pgdn": "pagedown", "page_down": "pagedown",
  "arrowup": "up", "arrowdown": "down", "arrowleft": "left", "arrowright": "right",
]

private let namedKeys: Set<String> = [
  "enter", "tab", "escape", "backspace", "delete", "space", "up", "down", "left", "right", "home", "end", "pageup", "pagedown",
  "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10", "f11", "f12",
]

// The same set as the TypeScript PUNCTUATION: its '\;' is a plain ';', so the backslash is not a key name.
private let punctuation: Set<Character> = ["`", "-", "=", "[", "]", ";", "'", ",", ".", "/"]

struct ParsedKeys {
  var modifiers: [Modifier]
  var key: String
}

/// "Cmd+Shift+T" → modifiers and one key. Anything unknown is refused rather than guessed.
func parseKeys(_ input: String) throws -> ParsedKeys {
  var parts = input.split(separator: "+", omittingEmptySubsequences: false)
    .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
  // A trailing "+" is the plus key itself ("ctrl++").
  if parts.count >= 2 && parts[parts.count - 1] == "" && parts[parts.count - 2] == "" {
    parts = Array(parts.dropLast(2)) + ["+"]
  }
  var modifiers: [Modifier] = []
  var key: String?
  for part in parts {
    if let modifier = modifierAliases[part] {
      if !modifiers.contains(modifier) { modifiers.append(modifier) }
      continue
    }
    if key != nil { throw HelperError("invalid_key", "Only one non-modifier key is allowed in \"keys\".") }
    let name = keyAliases[part] ?? part
    var valid = namedKeys.contains(name)
    if !valid, name.count == 1, let character = name.first {
      valid = (character.isASCII && (character.isLetter || character.isNumber) && character == Character(name.lowercased())) || punctuation.contains(character) || name == "+"
    }
    if !valid { throw HelperError("invalid_key", "Unsupported key \"\(String(part.prefix(20)))\".") }
    key = name
  }
  guard let key else { throw HelperError("invalid_key", "\"keys\" needs a key besides the modifiers.") }
  return ParsedKeys(modifiers: modifiers, key: key)
}

/// Physical key codes of the ANSI layout: what the named keys use everywhere, and what a character
/// falls back to when the keyboard layout cannot be read (MAC_KEYCODES of the JXA script).
let macKeyCodes: [String: CGKeyCode] = [
  "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
  "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32,
  "[": 33, "i": 34, "p": 35, "enter": 36, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46,
  ".": 47, "+": 24, "tab": 48, "space": 49, "`": 50, "backspace": 51, "escape": 53, "delete": 117, "home": 115, "end": 119, "pageup": 116,
  "pagedown": 121, "left": 123, "right": 124, "down": 125, "up": 126,
  "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
]

let modifierFlags: [Modifier: CGEventFlags] = [.shift: .maskShift, .ctrl: .maskControl, .alt: .maskAlternate, .meta: .maskCommand]
/// Virtual key codes of the left-hand modifier keys.
let modifierKeyCodes: [Modifier: CGKeyCode] = [.shift: 56, .ctrl: 59, .alt: 58, .meta: 55]

struct ResolvedKey {
  var code: CGKeyCode
  var needsShift: Bool
}

/// Where a character sits on the keyboard layout in use. Key codes are physical positions: on an AZERTY
/// Mac the code of "a" is the Q key, so cmd+a sent by code quit the app (live test, 30/11). The
/// ASCII-capable layout is read, as the system does for shortcuts on a non-Latin layout.
func resolveCharacter(_ character: String) -> ResolvedKey? {
  guard character.count == 1 else { return nil }
  let layout: [String: ResolvedKey]? = onMain { keyboardLayoutMap() }
  if let found = layout?[character] { return found }
  // No layout data (or a character the layout does not type): the ANSI position, as before.
  if let code = macKeyCodes[character] { return ResolvedKey(code: code, needsShift: character == "+") }
  return nil
}

/// Keypad key codes: "5" is the main row, not the keypad.
private let keypadCodes: Set<Int> = [65, 67, 69, 71, 75, 78, 81, 82, 83, 84, 85, 86, 87, 88, 89, 91, 92]

private func keyboardLayoutMap() -> [String: ResolvedKey]? {
  guard let source = TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue(),
        let raw = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else { return nil }
  let data = Unmanaged<CFData>.fromOpaque(raw).takeUnretainedValue()
  guard let bytes = CFDataGetBytePtr(data) else { return nil }
  let layout = UnsafeRawPointer(bytes).assumingMemoryBound(to: UCKeyboardLayout.self)
  let keyboardType = UInt32(CGEventSource(stateID: .hidSystemState)?.keyboardType ?? 0)
  var map: [String: ResolvedKey] = [:]
  // Unshifted first, so a character reachable both ways is typed without Shift.
  for shifted in [false, true] {
    for code in 0..<128 where !keypadCodes.contains(code) {
      var dead: UInt32 = 0
      var length = 0
      var chars = [UniChar](repeating: 0, count: 4)
      let state = UInt32(shifted ? (shiftKey >> 8) & 0xFF : 0)
      let status = UCKeyTranslate(layout, UInt16(code), UInt16(kUCKeyActionDown), state, keyboardType, OptionBits(kUCKeyTranslateNoDeadKeysBit), &dead, 4, &length, &chars)
      guard status == noErr, length == 1, chars[0] >= 0x20, chars[0] != 0x7F else { continue }
      let character = String(utf16CodeUnits: chars, count: 1).lowercased()
      if character.count == 1, map[character] == nil { map[character] = ResolvedKey(code: CGKeyCode(code), needsShift: shifted) }
    }
  }
  return map
}
