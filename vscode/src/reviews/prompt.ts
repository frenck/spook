import {
  env,
  type ExtensionContext,
  ExtensionMode,
  type TextDocument,
  Uri,
  window,
  workspace,
} from "vscode";

import { asking } from "../connection/open-questions.ts";
import { t } from "../i18n.ts";
import { referral } from "../referral.ts";
import { advance, dismissed } from "./eligibility.ts";

const key = "spook.marketplaceReview";
const reviews = referral(
  "https://marketplace.visualstudio.com/items?itemName=frenck.spook&ssr=false#review-details",
);

export function registerReview(
  context: ExtensionContext,
  recognized: (document: TextDocument) => Promise<boolean>,
  marketplace = false,
) {
  if (
    !marketplace ||
    context.extensionMode !== ExtensionMode.Production ||
    context.extension.id !== "frenck.spook" ||
    env.appHost !== "desktop" ||
    env.appName !== "Visual Studio Code" ||
    env.uriScheme !== "vscode"
  )
    return;

  const state = context.globalState;
  if (state.get(key) === dismissed) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let disposed = false;

  function active(doc: TextDocument) {
    return (
      !disposed &&
      workspace.isTrusted &&
      window.state.focused &&
      window.activeTextEditor?.document === doc &&
      !doc.isClosed &&
      workspace.getConfiguration("spook").get("reviews.enabled", true)
    );
  }

  async function consider(doc: TextDocument, ticket: number) {
    if (ticket !== generation || !active(doc) || !(await recognized(doc)))
      return;
    if (ticket !== generation || !active(doc)) return;
    const next = advance(state.get(key), new Date());
    if (!next) return;
    // Remember dismissal before showing anything, including across updates.
    await state.update(key, next.state);
    if (!next.eligible || ticket !== generation || !active(doc)) return;
    const review = { title: t("Leave a Review") };
    const choice = await asking(
      window.showInformationMessage(
        t(
          "How’s Spook working for you? An honest review helps other Home Assistant users decide whether to try it.",
        ),
        review,
        { title: t("Don’t Ask Again") },
      ),
    );
    if (!disposed && choice === review)
      await env.openExternal(Uri.parse(reviews));
  }

  context.subscriptions.push(
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (!contentChanges.length) return;
      clearTimeout(timer);
      const ticket = ++generation;
      if (
        document.uri.scheme !== "spook" &&
        !["yaml", "spook-yaml", "home-assistant"].includes(document.languageId)
      )
        return;
      if (
        !document.isDirty ||
        !advance(state.get(key), new Date()) ||
        !active(document)
      )
        return;
      timer = setTimeout(() => {
        // Asking for a review is never worth an error.
        void consider(document, ticket).catch(() => {});
      }, 30_000);
    }),
    {
      dispose() {
        disposed = true;
        clearTimeout(timer);
      },
    },
  );
}
