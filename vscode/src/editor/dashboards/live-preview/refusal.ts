// Why a change from the preview does not go into the YAML. The page has the
// words for it, in the language of Home Assistant.
export type Reason =
  // It is written in another file, or in a place that more of it use.
  | "elsewhere"
  // It would lose a comment, or mean something else afterwards.
  | "unsafe"
  // Something else looks the same on the page, and is not the same YAML.
  | "alike"
  // The same lines changed in VS Code in the meantime.
  | "moved_on"
  // The YAML has a mistake in it right now.
  | "mistake"
  // So much changed at once that finding out what went where takes too long.
  | "too_much"
  // The editor does not take a change.
  | "locked";

export class Refusal extends Error {
  readonly reason: Reason;

  constructor(reason: Reason) {
    super(reason);
    this.reason = reason;
  }
}
