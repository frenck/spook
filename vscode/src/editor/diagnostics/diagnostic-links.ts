import { env, Uri, window, workspace } from "vscode";

import { browserHome } from "../../connection/browser.ts";
import { openTab } from "../../connection/integrated-browser.ts";
import { t } from "../../i18n.ts";
import { referral } from "../../referral.ts";
import { tellAway } from "../away-notice.ts";
import { type Kind, type Node, rowIntegration } from "./diagnostics-tree.ts";
import type { DiagnosticsView } from "./diagnostics-view.ts";
import type { YamlLocation } from "./locations.ts";
import { headline } from "./redaction.ts";

const homePages: Record<Kind, string> = {
  repairs: "config/repairs",
  logs: "config/logs",
};

export type OpenLocation = (
  location: YamlLocation,
  current: () => boolean,
) => Promise<void>;

// As a plain text, which VS Code opens as it is. A Uri undoes the encoding of
// the address, and the "&" in a name then starts a field of its own.
export async function openAddress(address: string, failure: string) {
  if (!(await env.openExternal(address as unknown as Uri)))
    void window.showWarningMessage(failure);
}

async function openExternal(href: string, failure: string) {
  const opened = await env.openExternal(Uri.parse(href));
  if (!opened) void window.showWarningMessage(failure);
  return opened;
}

async function chooseLocation(locations: YamlLocation[]) {
  if (locations.length === 1) return locations[0];
  const picked = await window.showQuickPick(
    locations.map((location) => ({
      label: location.path,
      description: t("Line {0}", location.line),
      location,
    })),
    { title: t("Open Reported YAML"), matchOnDescription: true },
  );
  return picked?.location;
}

// Where a row leads to: the YAML it reports, its page in Home Assistant, and
// the page that explains it.
export class DiagnosticLinks {
  private readonly view: DiagnosticsView;
  private readonly openLocation: OpenLocation;
  private hint: { dispose(): void } | undefined;
  private hintRequest = 0;

  constructor(view: DiagnosticsView, openLocation: OpenLocation) {
    this.view = view;
    this.openLocation = openLocation;
  }

  async openYaml(node?: Node) {
    const { view } = this;
    const { remote } = view;
    if (!remote || !workspace.isTrusted || !view.valid(node)) return;
    if (!node.locations?.length) return;

    const location = await chooseLocation(node.locations);
    const live = () =>
      workspace.isTrusted && view.remote === remote && view.valid(node);
    if (location && live()) await this.openLocation(location, live);
  }

  async openInHome(selected?: Node) {
    const { view } = this;
    const node = view.latest(selected);
    if (selected && !node) return;
    if (view.away) return tellAway(view.away);
    const request = this.clearHint();
    const { remote } = view;
    if (!remote) return;

    const kind = node?.kind ?? "repairs";
    const active = () => remote === view.remote && request === this.hintRequest;
    const opened =
      (await openTab(remote, active, kind)) ||
      (active() && (await this.openHomePage(homePages[kind])));
    if (!opened || request !== this.hintRequest) return;
    if (view.valid(node) && node.row?.type === "repair")
      this.tellWhichRepair(node.row.item);
  }

  async openIntegration(selected?: Node) {
    const row = this.view.latest(selected)?.row;
    const path = row && rowIntegration(row);
    if (path) await this.openHomePage(path);
  }

  async openLink(selected?: Node) {
    const row = this.view.latest(selected)?.row;
    const link = row?.type === "repair" ? row.item.link : undefined;
    if (link)
      await openExternal(referral(link), t("Could not open this link."));
  }

  clearHint() {
    this.hint?.dispose();
    this.hint = undefined;
    return ++this.hintRequest;
  }

  // Every page opens on the address the user trusts for this home, and only
  // while that home is still the one on screen.
  private async openHomePage(path: string) {
    const { view } = this;
    const { remote, away, generation } = view;
    if (!remote) return;
    if (away) return void tellAway(away);
    try {
      const base = await browserHome(remote.home);
      if (
        !base ||
        generation !== view.generation ||
        new URL(base).hostname.endsWith(".invalid")
      )
        return;
      return await openExternal(
        new URL(path, base).href,
        t("Could not open Home Assistant in your browser."),
      );
    } catch {
      if (remote === view.remote)
        void window.showWarningMessage(
          t("Check the Home Assistant browser address."),
        );
    }
  }

  // Home Assistant opens the issue dialog from the list, without an
  // issue-specific route. Keep its title local and out of browser history.
  private tellWhichRepair(repair: { title: string; ignored: boolean }) {
    const name = headline(repair.title, 100).replaceAll("$(", "$ (");
    this.hint = window.setStatusBarMessage(
      repair.ignored
        ? t("In Repairs, show ignored issues and select “{0}”", name)
        : t("In Repairs, select “{0}”", name),
      15000,
    );
  }
}
