// Who has a part in a task besides the one doing it: people taking turns, and the partner it's accountable to.

import { pointsFor } from "./stats.ts";
import type { Task, TaskInput } from "./store.ts";

/** The people asked for don't fit together. */
export class PeopleProblem extends Error {}

/** The turns to come, starting with this person's. */
export function turnsFrom(rotation: string[], id: string): string[] {
  const at = rotation.indexOf(id);
  return at === -1 ? [] : [...rotation.slice(at), ...rotation.slice(0, at)];
}
/** Who has the run after this one is done. */
export const nextTurn = (task: Pick<Task, "rotation" | "ownerId">): string => turnsFrom(task.rotation, task.ownerId)[1] ?? task.ownerId;

/**
 * Who a task is for, takes turns at it and is its partner once `input` is saved. `was` is the task being edited. What's
 * left out stays as it was: an older app doesn't know about it, and it may have changed since a device was last online.
 */
export function peopleFor(input: TaskInput, creatorId: string, was: Task | null, usual: string | null): Required<Pick<Task, "ownerId" | "rotation" | "partnerId">> {
  if (!input.repeat && input.rotation?.length) throw new PeopleProblem("Only a repeating task can be done in turns.");
  const rotation = input.repeat ? (input.rotation ?? was?.rotation ?? []) : [];
  if (rotation.length === 1 || new Set(rotation).size < rotation.length) throw new PeopleProblem("Taking turns needs two or more different people.");

  // An older app always sends the owner it last saw, which mustn't move the turn
  const asked = rotation.length && !input.rotation ? undefined : input.ownerId;
  let ownerId = asked ?? was?.ownerId ?? creatorId;
  if (rotation.length && !rotation.includes(ownerId)) {
    if (asked !== undefined || !was) throw new PeopleProblem("Whoever has the first turn has to be one of the people taking turns.");
    // Their turn, but they've been taken off: it goes to the next one who's still in
    ownerId = turnsFrom(was.rotation, ownerId).find((id) => rotation.includes(id)) ?? rotation[0]!;
  }

  // Whoever manages the task asks to unlock it, so as its partner they'd be asking themselves
  const barred = (id: string) => id === creatorId || id === ownerId || rotation.includes(id);
  if (input.partnerId && barred(input.partnerId)) throw new PeopleProblem("An accountability partner can't be someone who does or manages the task.");
  const partnerId = input.partnerId !== undefined ? input.partnerId : was ? was.partnerId : usual;
  return { ownerId, rotation, partnerId: partnerId && !barred(partnerId) ? partnerId : null };
}

/** All that a task's partner sees of it. */
export const forPartner = (t: Task) => ({ id: t.id, title: t.title, due: t.due, ownerId: t.ownerId, creatorId: t.creatorId, status: t.status, locked: t.locked, unlockAsked: t.unlockAsked, points: pointsFor(t, Date.now()) });
/** All that the others see while it isn't their turn. */
export const forTurn = (t: Task) => ({ id: t.id, title: t.title, due: t.due, ownerId: t.ownerId, rotation: t.rotation });
