// Long enough to draw a burst in one go, short enough to feel at once.
const batch = 150;
// A power sensor can change many times a second. That is too fast to read.
const rest = 2000;

// Draws rows together, and gives every row some rest in between.
export function rowPace(draw: (ids: string[]) => void) {
  const waiting = new Set<string>();
  const drawn = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let due = 0;

  function rested(id: string) {
    return (drawn.get(id) ?? -Infinity) + rest;
  }

  function plan() {
    if (!waiting.size) return;
    const now = Date.now();
    let next = Infinity;
    for (const id of waiting)
      next = Math.min(next, Math.max(now + batch, rested(id)));
    if (timer !== undefined && due <= next) return;

    clearTimeout(timer);
    due = next;
    timer = setTimeout(flush, next - now);
  }

  function flush() {
    timer = undefined;
    const now = Date.now();
    const ready = [...waiting].filter((id) => rested(id) <= now);
    for (const id of ready) {
      waiting.delete(id);
      drawn.set(id, now);
    }
    if (ready.length) draw(ready);
    plan();
  }

  return {
    touch(ids: Iterable<string>) {
      for (const id of ids) waiting.add(id);
      plan();
    },
    clear() {
      clearTimeout(timer);
      timer = undefined;
      waiting.clear();
      drawn.clear();
    },
  };
}
