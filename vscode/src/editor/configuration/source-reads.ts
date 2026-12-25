// Keep the same four-read bound as include traversal. Only overlap I/O:
// apply results and character budgets in source order, even after failures.
export async function* readSources<T>(
  items: readonly T[],
  read: (item: T) => Promise<string | undefined>,
  current: () => boolean,
) {
  const width = 4;
  for (let start = 0; start < items.length; start += width) {
    if (!current()) return;
    const batch = items.slice(start, start + width);
    const texts = await Promise.all(
      batch.map(async (item) => {
        if (!current()) return;
        try {
          return await read(item);
        } catch {
          // One file that cannot be read must not stop the others.
          return;
        }
      }),
    );
    for (const [index, item] of batch.entries()) {
      if (!current()) return;
      yield { item, text: texts[index] };
    }
  }
}
