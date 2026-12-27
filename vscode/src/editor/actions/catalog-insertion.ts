import type { TextDocument } from "vscode";

import type { ResolveSource } from "../completion/source.ts";
import type { HomeData } from "../home/home-data.ts";
import { targetSlot } from "../target-insertion/target-slot.ts";
import { actionSnippet } from "./action-insertion.ts";
import { detailsFor, type Entry } from "./catalog.ts";
import { platformSnippet } from "./platform-insertion.ts";

export type Details = NonNullable<Awaited<ReturnType<typeof detailsFor>>>;

type InsertionPlan =
  | { problem?: undefined; start: number; end: number; snippet: string }
  | { problem: "home" | "slot" | "unavailable" };

// One plan for the Insert command and for a drop on the editor. It only reads:
// the document, and the schema of an operation this home's catalog lists.
// Nothing here calls an action. An undefined plan means something moved on
// while waiting, and the caller stays silent.
export async function planInsertion(
  resolve: ResolveSource,
  { doc, offset }: { doc: TextDocument; offset: number },
  { data, node, details }: { data: HomeData; node: Entry; details?: Details },
  current: () => boolean,
): Promise<InsertionPlan | undefined> {
  const source = await resolve(doc, offset);
  if (!current()) return;

  if (
    !source?.data ||
    source.data.actions !== data.actions ||
    !source.current()
  )
    return { problem: "home" };

  const slot = targetSlot(source, offset);
  if (slot?.kind !== node.scope) return { problem: "slot" };

  const operation =
    details ?? (await detailsFor(data, node).catch(() => undefined));
  if (!current() || !source.current()) return;
  if (!operation) return { problem: "unavailable" };

  const snippet =
    "scope" in operation
      ? platformSnippet(operation, slot)
      : actionSnippet(operation, slot);
  return { start: slot.start, end: slot.end, snippet };
}
