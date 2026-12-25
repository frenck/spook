import type { Remote } from "../../../connection/session.ts";
import { can } from "../../../protocol/capabilities.ts";
import { type Answer, type Item, itemId, readAnswers } from "./ignored.ts";

export const knowsIgnored = ({ client }: Remote) =>
  can({ client }, "editor.ignored");

// More at once is more than the home answers about.
const atOnce = 5000;

export async function readIgnored(remote: Remote, items: Item[]) {
  const answers = new Map<string, Answer>();
  for (let start = 0; start < items.length; start += atOnce) {
    const asked = items
      .slice(start, start + atOnce)
      .map(({ kind, key }) => ({ kind, key }));
    const known = readAnswers(
      await remote.client.request("spook/editor/ignored", { items: asked }),
    );
    // The home leaves out what it does not know, and ignores nothing of that.
    for (const item of asked) {
      const id = itemId(item);
      answers.set(
        id,
        known.get(id) ?? { excluded: false, findings: [], off: new Map() },
      );
    }
  }
  return answers;
}
