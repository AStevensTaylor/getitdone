// Tags and health data are for phones. The screens don't offer them here.
type Tag = { id?: string; problem?: "missing" | "off" | "changes" };
type Count = { amount?: number; problem?: "missing" | "unsupported" | "refused" };
export const Tags = { read: async (): Promise<Tag> => ({ problem: "missing" }), stop: async () => {} };
export const Health = { count: async (_what: string, _from: number, _to: number): Promise<Count> => ({ problem: "unsupported" }) };
