// What the limits in an answer mean, in words. One this extension does not know
// is of a newer Spook, and says nothing.
export function notesFor(
  limits: string[],
  notes: Record<string, () => string>,
): string[] {
  return limits.flatMap((limit) =>
    Object.hasOwn(notes, limit) ? notes[limit]() : [],
  );
}
