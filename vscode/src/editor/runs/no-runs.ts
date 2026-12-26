import { window } from "vscode";

import { t, withoutLinks } from "../../i18n.ts";
import type { RunItem, WhyNone } from "./run-list.ts";

type Reasons = Record<WhyNone["reason"], string>;

// Whole sentences: "this automation" is not the same word everywhere in every
// language.
const automation: Reasons = {
  off: "Home Assistant has no runs of this automation. It is off, so it does not run by itself.",
  not_loaded:
    "Home Assistant has no runs of this automation. It could not load the automation, so it does not run.",
  no_id:
    "Home Assistant has no runs of this automation. It only keeps runs of an automation with an id: in its YAML, and this one has none.",
  keeps_none:
    "Home Assistant keeps no runs of this automation, because its stored_traces is 0.",
  not_since_start:
    "Home Assistant recorded no runs of this automation since it started.",
  unknown:
    "Home Assistant has no runs of this automation. Spook cannot tell why.",
};
const script: Reasons = {
  ...automation,
  not_loaded:
    "Home Assistant has no runs of this script. It could not load the script, so it does not run.",
  keeps_none:
    "Home Assistant keeps no runs of this script, because its stored_traces is 0.",
  not_since_start:
    "Home Assistant recorded no runs of this script since it started.",
  unknown: "Home Assistant has no runs of this script. Spook cannot tell why.",
};

type Ways = {
  turnOn: () => unknown;
  check: () => unknown;
  openFile: () => unknown;
  keepMore?: () => unknown;
};

// The way to do something about it, when there is one from here. Whether it can
// be changed here is not always known.
function wayOut(
  { reason }: WhyNone,
  managed: boolean | undefined,
  ways: Ways,
): [string, () => unknown] | undefined {
  if (reason === "off") return [t("Turn On"), ways.turnOn];
  if (reason === "not_since_start" || reason === "unknown") return;
  if (managed === false) return [t("Open YAML File"), ways.openFile];
  if (!managed) return;
  if (reason === "not_loaded")
    return [t("Validate in Home Assistant"), ways.check];
  if (reason === "keeps_none" && ways.keepMore)
    return [t("Keep More Runs…"), ways.keepMore];
}

export async function tellNoRuns(
  why: WhyNone,
  { domain, id }: RunItem,
  managed: boolean | undefined,
  ways: Ways,
) {
  const sentences = domain === "automation" ? automation : script;
  const message = [t(sentences[why.reason]), why.problem, `(${id})`]
    .filter(Boolean)
    .join(" ");
  const way = wayOut(why, managed, ways);
  const picked = await window.showInformationMessage(
    withoutLinks(message),
    ...(way ? [way[0]] : []),
  );
  if (way && picked === way[0]) await way[1]();
}
