import type { Remote } from "../connection/session.ts";
import { t } from "../i18n.ts";
import { can, type Capability } from "../protocol/capabilities.ts";

// What an older Spook in Home Assistant cannot do yet. Each has to read well
// after "This needs a newer Spook in Home Assistant:".
const features = {
  handoff: "opening an item from Home Assistant",
  open: "opening your automations, scripts, scenes and dashboards",
  create: "creating items",
  edit: "editing items",
  rename: "renaming items",
  delete: "deleting items",
  category: "changing categories",
  categoryFolder: "editing category folders",
  icon: "changing icons",
  labels: "changing labels",
  files: "opening the configuration folder",
  logs: "opening logs",
  search: "searching your home",
  audit: "finding missing entities, devices and areas",
  dashboardLinks: "checking dashboard links",
  validate: "checking your YAML in Home Assistant",
  templates: "checking templates",
  inspect: "inspecting an item",
  dashboardPreview: "showing a dashboard draft",
  icons: "browsing icons",
  xray: "X-ray",
  esphome: "finding ESPHome devices",
  entityRuns: "finding runs that used an entity",
  recentRuns: "listing the runs of your home",
  linkedRuns: "following a run to another run",
  why: "finding out why an entity changed",
  whyNot: "finding out why an automation did not run",
  tryNow: "trying an automation or script before it runs",
  runNow: "running something from here",
  ownBlueprint: "making an automation or script of a blueprint your own",
  createHelper: "creating helpers",
};
export type Feature = keyof typeof features;

// One short line. An empty view shows it for as long as it is true.
export function tooOldMessage(feature: Feature) {
  return t(
    "This needs a newer Spook in Home Assistant: {0}.",
    t(features[feature]),
  );
}

export class SpookTooOld extends Error {
  readonly remote: Remote;
  readonly feature: Feature;

  constructor(remote: Remote, feature: Feature) {
    super(tooOldMessage(feature));
    this.remote = remote;
    this.feature = feature;
  }
}

export function requireSpook(
  remote: Remote,
  capability: Capability,
  feature: Feature,
) {
  if (!can(remote, capability)) throw new SpookTooOld(remote, feature);
}
