// Home Assistant takes one item for a list of one, also in the configuration it
// keeps with a run. One that is still empty, like an else: with nothing below
// it, is a list of none.
export function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value == null ? [] : [value];
}
