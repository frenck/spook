import { t } from "../../i18n.ts";

export const completeInputsCommand = "spook.completeRequiredInputs";

// Attach to a suggestion that decides which settings its row needs.
export function completeInputs() {
  return { command: completeInputsCommand, title: t("Required inputs") };
}
