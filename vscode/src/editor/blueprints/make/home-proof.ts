import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import { can } from "../../../protocol/capabilities.ts";
import { mapping } from "../../../protocol/values.ts";
import type { NewBlueprint } from "./blueprint.ts";
import { doesOther, doesTheSame, filledIn, useOf } from "./proof.ts";
import { suggestedPath } from "./save.ts";
import type { Source } from "./source.ts";
import type { Subject } from "./subject.ts";

// Home Assistant has the last word about what a blueprint does. It cannot say
// so without a connection, and then the way Spook fills it in has to do.
// Throws when the blueprint does something else than what it was made from.
// Otherwise it gives the line for the page that says how that was checked.
export async function prove(
  { home, valid }: Subject,
  source: Source,
  made: NewBlueprint,
  name: string,
  current: () => Remote | undefined,
) {
  const filled = filledIn(source, made);
  if (!filled || !doesTheSame(source, made, filled))
    throw new Error(doesOther());

  const provenHere = t(
    "Spook filled this in with the values of now, and it does the same as what you have. Home Assistant did not look at it.",
  );
  const remote = current();
  if (
    !remote ||
    remote.home !== home ||
    !can(remote, "editor.fill_in_blueprint")
  )
    return provenHere;

  let answer: Record<string, unknown>;
  try {
    answer = await remote.client.request<Record<string, unknown>>(
      "spook/editor/fill_in_blueprint",
      {
        kind: source.kind,
        config: useOf(source, suggestedPath(name), made),
        blueprint: made.text,
      },
    );
  } catch (error) {
    if (current() !== remote && valid()) return provenHere;
    throw error;
  }

  if (typeof answer.problem === "string")
    throw new Error(
      t(
        "Home Assistant cannot use this blueprint, so Spook does not save it: {0}",
        answer.problem,
      ),
    );
  if (!mapping(answer.config) || !doesTheSame(source, made, answer.config))
    throw new Error(doesOther());

  return t(
    "Home Assistant filled this in with the values of now, and it does the same as what you have.",
  );
}
