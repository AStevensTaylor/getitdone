/** As in mobile/modules/incoming. Nothing is shared to the desktop app. */
export interface Incoming {
  id: string;
  page: "share" | "add" | "task";
  taskId?: string;
  text?: string;
  picture?: { uri: string; fileName: string; mimeType: string; width: number; height: number };
  problem?: string;
}
export default {
  peek: (): Incoming | null => null,
  take: (): Incoming | null => null,
  addListener: (_event: "incoming", _then: () => void) => ({ remove: () => {} }),
};
