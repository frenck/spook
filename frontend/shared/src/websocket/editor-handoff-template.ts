/**
 * `spook/editor/handoff_template`: a ticket to open a template that is saved
 * nowhere in VS Code, like the one in the template tool. Administrators only.
 *
 * Like the ticket for a saved document (`editor-handoff.ts`): it works once,
 * for a minute. The text waits in the memory of Home Assistant, and the
 * address only holds the ticket.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type { SpookHandoffAnswer } from "./editor-handoff";

/** A template on its way to VS Code. */
export interface SpookTemplate {
  kind: "template";
  template: string;
}

export const requestSpookTemplateHandoff = (
  hass: Pick<HomeAssistant, "callWS">,
  { template }: SpookTemplate,
): Promise<SpookHandoffAnswer> =>
  callSpookCommand<SpookHandoffAnswer>(hass, "spook/editor/handoff_template", {
    template,
  });
