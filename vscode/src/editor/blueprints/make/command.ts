import {
  commands,
  type ExtensionContext,
  type TextEditor,
  window,
  workspace,
} from "vscode";

import { t } from "../../../i18n.ts";
import { reportError } from "../../workspace/document-commands.ts";
import { makeBlueprint, type NewBlueprint } from "./blueprint.ts";
import { canBeInput, type Candidate, candidatesIn } from "./candidates.ts";
import { detailsOf } from "./details.ts";
import { fixedIn } from "./fixed.ts";
import { prove } from "./home-proof.ts";
import { type Details, suggestedInputs, takenNames } from "./inputs.ts";
import type { Remark } from "./page.ts";
import { doesOther } from "./proof.ts";
import { ProposalPage } from "./proposal-page.ts";
import { askInputs, askNames } from "./questions.ts";
import { whyNotSaved } from "./save.ts";
import { outdented, type Source, sourceOf } from "./source.ts";
import { changed, type MakeHost, subjectOf } from "./subject.ts";
import { fixedText, folderOf, leftText, linesText } from "./words.ts";

// Turns an automation or script the person has into a blueprint.
export function registerMakeBlueprint(
  context: ExtensionContext,
  host: MakeHost,
) {
  let page: ProposalPage | undefined;

  async function start(editor: TextEditor) {
    const subject = await subjectOf(editor, host);
    const { kind, valid } = subject;
    const written = subject.inFile
      ? outdented(subject.written)
      : subject.written;
    const source = sourceOf(kind, written, subject.inFile);
    if ("problem" in source) throw new Error(source.problem);

    const details = await detailsOf(subject.data);
    const candidates = candidatesIn(source, details);
    const chosen = await chooseInputs(source, candidates, details, valid);
    if (!chosen) return;

    const taken = takenNames(source);
    const inputs = await askNames(
      suggestedInputs(chosen, taken, details),
      taken,
      details,
    );
    if (!inputs) return;
    if (!valid()) throw changed();

    const name = nameFor(source);
    const { description } = source.config;
    const about = typeof description === "string" ? description.trim() : "";
    const made = makeBlueprint(
      source,
      { name, ...(about && { description: about }) },
      inputs,
      details,
    );
    if (!made) throw new Error(doesOther());
    const checked = await prove(subject, source, made, name, host.current);
    if (!valid()) throw changed();

    const fixed = fixedIn(source, candidates, inputs);
    const remarks = (secret: boolean) =>
      fixed
        .filter(({ kind }) => (kind === "secret") === secret)
        .map((one) =>
          remark(one.places.map(made.lineOf), fixedText(one, details)),
        );
    const secrets = remarks(true);
    const why = whyNotSaved(host.current(), subject.home, host.studioFolder());
    page?.close();
    page = new ProposalPage(
      { subject, source, made, name, hasSecrets: !!secrets.length },
      host,
      {
        state: "ready",
        name,
        text: made.text,
        checked,
        secrets,
        left: leftRemarks(made),
        fixed: remarks(false),
        ...(why && {
          notSaved: [
            why,
            t(
              "Open it as a document and save that yourself, in {0} in the configuration folder of your home.",
              folderOf(kind),
            ),
          ],
        }),
      },
      // It holds the document and what is known of the home.
      (closed) => {
        if (page === closed) page = undefined;
      },
    );
  }

  context.subscriptions.push(
    { dispose: () => page?.close() },
    commands.registerCommand("spook.makeBlueprint", async () => {
      const editor = window.activeTextEditor;
      try {
        if (!editor || !workspace.isTrusted)
          throw new Error(
            t("Put the cursor in an automation or a script first."),
          );
        await start(editor);
      } catch (error) {
        await reportError(error);
      }
    }),
  );
  return { refresh: () => page?.refresh() };
}

// Which values become an input. A blueprint cannot have a secret in it, so
// that one always does and is no choice.
async function chooseInputs(
  source: Source,
  candidates: Candidate[],
  details: Details | undefined,
  valid: () => boolean,
) {
  const possible = candidates.filter(canBeInput);
  if (!possible.length)
    throw new Error(
      t(
        "There is nothing in here that can become an input, so a blueprint of it would be the same for everybody.",
      ),
    );
  if (!valid()) throw changed();

  const choice = possible.filter((one) => !isSecretName(one));
  const ticked = choice.length ? await askInputs(source, choice, details) : [];
  return (
    ticked &&
    possible.filter((one) => isSecretName(one) || ticked.includes(one))
  );
}

const isSecretName = ({ kind, value }: Candidate) =>
  kind === "secret" && String(value).startsWith("!secret ");

function nameFor({ kind, config: { alias } }: Source) {
  if (typeof alias === "string" && alias.trim()) return alias.trim();
  return kind === "script" ? t("My script") : t("My automation");
}

function remark(lines: number[], text: string): Remark {
  return { lines, where: linesText(lines), text };
}

// One row for each reason, with every line it is about.
function leftRemarks({ left }: NewBlueprint) {
  const rows = new Map<string, number[]>();
  for (const one of left) {
    const text = leftText(one);
    rows.set(text, [...(rows.get(text) ?? []), one.line]);
  }
  return [...rows].map(([text, lines]) => remark(lines, text));
}
