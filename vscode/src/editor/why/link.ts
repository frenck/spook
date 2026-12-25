import { askLink } from "../answer/link.ts";
import type { HomeData } from "../home/home-data.ts";
import { attributeHandle } from "../hover/attribute-link.ts";
import { whyNotQuestion } from "./question.ts";

// Only a home that can answer gets the question.
export function whyNotLink(home: HomeData, id: string) {
  const handle = home.answersWhyNot && attributeHandle(home, id);
  if (!handle) return;
  return askLink("question", whyNotQuestion(), "spook.whyNotRun", [handle]);
}
