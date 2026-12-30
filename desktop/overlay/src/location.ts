export interface Position { lat: number; lon: number; accuracy: number }
export const position = (): Promise<Position> => Promise.reject(new Error("Check in from your phone."));
