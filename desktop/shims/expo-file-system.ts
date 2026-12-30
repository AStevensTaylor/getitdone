// The little of expo-file-system that the app uses.

import { files, info, uriOf } from "../host";

export class Directory {
  uri: string;
  /** Files make their folder when they're written. */
  exists = true;
  constructor(parent: Directory | string, name?: string) {
    this.uri = typeof parent === "string" ? parent : `${parent.uri}/${name}`;
  }
  create(_options?: { intermediates?: boolean }) {}
}
export const Paths = { get document() { return new Directory(uriOf(info.folder)); } };

export class File {
  uri: string;
  constructor(parent: Directory | string, name?: string) {
    this.uri = typeof parent === "string" ? parent : `${parent.uri}/${name}`;
  }
  base64 = () => files.read(this.uri);
  copy = async (to: File) => files.write(to.uri, await files.read(this.uri));
  delete() {
    void files.remove(this.uri).catch((e: unknown) => console.warn("Deleting:", e));
  }
}
