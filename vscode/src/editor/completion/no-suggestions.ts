import { noteMistake } from "../../log.ts";

// While typing, a home without an answer is no reason for a message.
export function noSuggestions(error: unknown): never[] {
  noteMistake("suggestions", error);
  return [];
}
