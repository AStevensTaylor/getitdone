import { requireNativeModule, type NativeModule } from "expo";

/** Something from outside the app: text or a picture that was shared, or the page a link asks for. */
export interface Incoming {
  id: string;
  /** "share", or the page to open: "add" or "task". */
  page: "share" | "add" | "task";
  taskId?: string;
  text?: string;
  /** Shrunk already, and written again without its details. The size and type are the original's. */
  picture?: { uri: string; fileName: string; mimeType: string; width: number; height: number };
  problem?: string;
}

declare class IncomingModule extends NativeModule<{ incoming: () => void }> {
  /** What came in last, until it's taken. */
  peek(): Incoming | null;
  take(): Incoming | null;
}
export default requireNativeModule<IncomingModule>("Incoming");
