/**
 * What the words beside the Connections lens say for part of the home,
 * like one floor, over what they say of the whole.
 */
import type { Icon } from "../../spook-icons";

export interface SideWords {
  title: string;
  lead: string;
  /** What the ghost says. */
  say: string;
  /** Said once, before what I cannot see. */
  note?: { icon: Icon; title: string; text: string };
}
