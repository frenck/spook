/**
 * What the words beside the Connections lens say for part of the home,
 * like one floor, over what they say of the whole.
 */
export interface SideWords {
  title: string;
  lead: string;
  /** What the ghost says. */
  say: string;
  /**
   * What the ghost says already covers every network here that tells how
   * well a device is heard, not which way it goes: no card for each.
   */
  waysUnsaid?: boolean;
}
