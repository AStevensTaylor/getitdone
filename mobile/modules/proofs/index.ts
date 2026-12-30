import { requireNativeModule } from "expo";

interface Tags {
  /** Neither: it was stopped. */
  read(): Promise<{ id?: string; problem?: "missing" | "off" | "changes" }>;
  stop(): Promise<void>;
}
interface Health {
  count(what: string, from: number, to: number): Promise<{ amount?: number; problem?: "missing" | "unsupported" | "refused" }>;
}
export const Tags = requireNativeModule<Tags>("Tags");
export const Health = requireNativeModule<Health>("Health");
