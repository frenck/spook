import { t } from "../../i18n.ts";

export const completeInputsCommand = "spook.completeRequiredInputs";

// Attach to a suggestion that decides which settings its row needs.
export function completeInputs() {
  return { command: completeInputsCommand, title: t("Required inputs") };
}

// Attach to a key of which VS Code can suggest the value right away.
export function suggestValues() {
  return {
    command: "editor.action.triggerSuggest",
    title: t("Suggest values"),
  };
}
