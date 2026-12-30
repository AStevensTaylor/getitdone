// What each desktop's native code does for the app. Everything is a promise, and what isn't plain text goes as JSON, so
// that it's the same to write in C++ for GTK, C++ for Windows and Objective-C for Mac.

import type { TurboModule } from "react-native";
import { TurboModuleRegistry } from "react-native";

export interface Spec extends TurboModule {
  /** What's known when the app starts: the Info in host.ts, as JSON. */
  start(): Promise<string>;
  /** A file's bytes in base64, or null when it isn't there. Paths are absolute. */
  read(path: string): Promise<string | null>;
  /** Write a file whole or not at all, making its folder if need be. */
  write(path: string, base64: string): Promise<void>;
  remove(path: string): Promise<void>;
  /**
   * Take a picture of the screen, without this app in it, and keep it as a JPEG no longer than `longSide` at `path`.
   * `how` is one of the Info's captures. The Picture in host.ts as JSON, or null when the person changed their mind.
   */
  capture(how: string, path: string, longSide: number): Promise<string | null>;
  /** The same for a photo the person picks from their files. */
  pick(path: string, longSide: number): Promise<string | null>;
  notify(id: string, title: string, body: string): Promise<void>;
  /** Take a notification away again. */
  dismiss(id: string): Promise<void>;
  /** Waits until the person opens a notification, and gives its id. */
  opened(): Promise<string>;
  /** Whether to open, in the background, when the person signs in to the computer. */
  startAtLogin(on: boolean): Promise<void>;
  /** Download an update, check that its SHA-256 is this, and install it, which closes the app. */
  update(url: string, sha256: string): Promise<void>;
}

export default TurboModuleRegistry.getEnforcing<Spec>("GetItDoneHost");
