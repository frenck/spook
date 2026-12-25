import type { ExtensionContext, TextEditor } from "vscode";

import { t } from "../../../i18n.ts";
import { registerYamlReview } from "../../yaml/review.ts";

export function registerDashboardReview(context: ExtensionContext) {
  const review = registerYamlReview(
    context,
    "spook-dashboard-review",
    t("Could not review the dashboard changes. The draft was left unchanged."),
  );
  return (
    editor: TextEditor,
    title: string,
    next: string,
    current: () => boolean,
  ) =>
    review(
      editor,
      title,
      next,
      current,
      t("Apply the reviewed changes to the dashboard draft?"),
    );
}
