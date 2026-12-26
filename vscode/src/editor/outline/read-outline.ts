import { managedInputEntities } from "../blueprints/entity-inputs.ts";
import type { CompletionSource } from "../completion/source.ts";
import { instance } from "../configuration/blueprints/inputs.ts";
import {
  type Content,
  outlineDocument,
  readContent,
  type Use,
} from "./content.ts";

// The entities in the inputs of a blueprint. Only a unique installed definition
// can distinguish an entity input from ordinary text that happens to look like
// an entity ID.
async function inputEntities(
  source: CompletionSource,
  blueprint: Content["blueprint"],
): Promise<Use[]> {
  const { kind, text, data } = source;
  if (kind !== "automation" && kind !== "script") return [];
  if (!data?.blueprints || !blueprint?.inputs.length) return [];

  // Without the blueprint its inputs stay plain text.
  const installed = await data.blueprints(kind).catch(() => []);
  const matches = installed.filter(({ path }) => path === blueprint.path);
  const use = instance(text);
  if (matches.length !== 1 || !use) return [];
  return managedInputEntities(text, use, matches[0]);
}

// Reads in one go while the source is current, so lines match the offsets. The
// inputs of a blueprint follow when the home said what is installed.
export async function readOutline(source: CompletionSource, managed: boolean) {
  const parsed = outlineDocument(source);
  const content = readContent(source, parsed);
  if (!managed || !content.uses) return { content, parsed };

  const inputs = await inputEntities(source, content.blueprint);
  if (!inputs.length) return { content, parsed };
  const uses = [...content.uses, ...inputs].sort((a, b) => a.start - b.start);
  return { content: { ...content, uses }, parsed };
}
