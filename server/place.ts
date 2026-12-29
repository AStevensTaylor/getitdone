// Proving a task by being somewhere. People save the places they use, and a task keeps its own copy of the place.

import { z } from "zod";

export const PlaceBody = z.object({
  name: z.string().trim().min(1, "Give the place a name.").max(60),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
});
export const CheckInBody = z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180), accuracy: z.number().min(0) });
export type Position = z.infer<typeof CheckInBody>;

export interface Place extends z.infer<typeof PlaceBody> {
  id: string;
}
/** What's kept of a check-in: how far off it was, not where. */
export interface CheckIn {
  metres: number;
  accuracy: number;
  at: string;
}

/** How close counts as there. Enough for a large building and its car park. */
const RADIUS = 150;
/** Phones are often a little out indoors, so allow for that, but not for a guess that covers half the town. */
const MAX_ALLOWANCE = 100;
const MAX_ACCURACY = 1000;

export function metresBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Why a position doesn't count as being at a place. Null: it does. */
export function notThere(place: Place, at: Position): string | null {
  if (at.accuracy > MAX_ACCURACY) return "Your device only knows roughly where you are. Turn on precise location and try again.";
  const metres = metresBetween(place, at);
  if (metres <= RADIUS + Math.min(at.accuracy, MAX_ALLOWANCE)) return null;
  return `You're ${metres < 1000 ? `${Math.round(metres / 10) * 10} m` : `${(metres / 1000).toFixed(1)} km`} from ${place.name}.`;
}
