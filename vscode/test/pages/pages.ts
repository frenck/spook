import type { Uri, Webview } from "vscode";

import { detailsPage } from "../../src/connection/details/page.ts";
import { problemPage } from "../../src/connection/details/problem-page.ts";
import { connectionReport } from "../../src/connection/details/report.ts";
import type { Remote } from "../../src/connection/session.ts";
import { welcomeHtml } from "../../src/connection/welcome-html.ts";
import { makePage } from "../../src/editor/blueprints/make/page.ts";
import { previewPage } from "../../src/editor/dashboards/preview-page.ts";
import { detailHtml } from "../../src/editor/diagnostics/detail.ts";
import { LogReport } from "../../src/editor/diagnostics/log-report.ts";
import type { RepairStep } from "../../src/editor/diagnostics/repair-flow.ts";
import { reportPage } from "../../src/editor/diagnostics/report-page.ts";
import { tryPage } from "../../src/editor/dry-run/page.ts";
import { page as entityPage } from "../../src/editor/explore/inspection/page.ts";
import {
  graphHtml,
  readingHtml,
} from "../../src/editor/explore/xray/graph/layout.ts";
import { iconPage } from "../../src/editor/icons/icon-page.ts";
import { scratchPage } from "../../src/editor/scratchpad/page.ts";
import { simulationPage } from "../../src/editor/simulation/page.ts";
import { whyPage } from "../../src/editor/why/page.ts";
import { initializeGhosts } from "../../src/pages/ghost.ts";

// The media folder, and a webview that gives its files the address they get in
// VS Code on a desktop.
export function useMedia() {
  const file = (path: string): unknown => ({
    path,
    with: (change: { path: string }) => file(change.path),
  });
  initializeGhosts(file("/spook/media") as Uri);
}

export const host = "https://file%2B.vscode-resource.vscode-cdn.net";
export const webview = {
  asWebviewUri: ({ path }: Uri) => ({ toString: () => host + path }),
} as unknown as Webview;

type EntityPage = Parameters<typeof entityPage>[0];
const lamp = { id: "light.hall", name: "Hall" } as EntityPage["leaves"][number];
const hall: Omit<EntityPage, "id" | "leaves" | "device"> = {
  home: "Home",
  title: "Hall",
  folders: true,
  location: "",
  webview,
};

const remark = { lines: [2], where: "Line 2", text: "Look here." };

export function blueprintPage(notSaved?: string[]) {
  return makePage(
    "Home",
    {
      state: "ready",
      name: "Hall",
      text: "blueprint:\n  name: Hall\n",
      checked: "It does the same.",
      secrets: [remark],
      left: [remark],
      fixed: [remark],
      notSaved,
    },
    webview,
  );
}

export function savedBlueprintPage() {
  return makePage(
    "Home",
    {
      state: "saved",
      name: "Hall",
      file: "blueprints/automation/my_blueprints/hall.yaml",
      notes: ["Not listed yet."],
      use: { label: "Let This Automation Use It", about: "It can." },
      canOpen: true,
    },
    webview,
  );
}

export function repairPage(flow?: RepairStep, linked = false) {
  return detailHtml({
    row: {
      type: "repair",
      item: {
        key: "test",
        severity: "warning",
        domain: "hall",
        issueId: "lamp",
        title: "Lamp",
        fixable: true,
        ignored: false,
        document: { kind: "automation", id: "hall", key: "1" },
      } as never,
    },
    version: 1,
    canOpenYaml: linked,
    canOpenDocument: linked,
    canAskCopilot: true,
    step: flow,
    webview,
  });
}

export function logPage(certainty: "sure" | "probably") {
  const item = {
    key: "test",
    level: "ERROR",
    logger: "hall",
    messages: ["Lamp"],
    exception: "",
    count: 1,
    origin: {
      certainty,
      integrations: [
        {
          domain: "hall",
          name: "Hall",
          custom: false,
          replacesBuiltIn: false,
          foundation: false,
          libraries: [],
        },
      ],
    },
  };
  return detailHtml({
    row: { type: "log", item },
    version: 1,
    canOpenYaml: true,
    canAskCopilot: true,
    report: new LogReport(item, "2026.12.1"),
    webview,
  });
}

export function graphPage(coverage: "read" | "partial" = "read") {
  const side = { groups: [], notes: [], coverage, retry: false } as Parameters<
    typeof graphHtml
  >[0]["uses"];
  return graphHtml(
    {
      title: "Hall",
      subtitle: "light.hall",
      uses: side,
      usedBy: side,
      back: true,
      inspect: true,
      panel: true,
    },
    "nonce",
    webview,
  );
}

export const devicePage = (...lamps: (typeof lamp)[]) =>
  entityPage({ ...hall, id: "a", leaves: lamps, device: true });

// Every page Spook draws in VS Code, by the file that draws it.
export async function everyPage() {
  const remote = {
    name: "Home",
    home: "https://home.test/",
    address: "https://home.test/",
    client: { result: { capabilities: [] }, request: async () => ({}) },
  } as unknown as Remote;
  const report = await connectionReport(remote);
  return [
    ["connection/welcome-html.ts", welcomeHtml("nonce", "desktop", webview)],
    [
      "connection/details/page.ts",
      detailsPage(remote, report, {
        desktop: true,
        extension: "7.0.0",
        canSignOut: true,
      }),
    ],
    ["connection/details/problem-page.ts", problemPage("Spook 7.0.0")],
    ["editor/blueprints/make/page.ts", blueprintPage()],
    ["editor/blueprints/make/page.ts", blueprintPage(["Not connected."])],
    ["editor/blueprints/make/page.ts", savedBlueprintPage()],
    ["editor/simulation/page.ts", simulationPage()],
    ["editor/dashboards/preview-page.ts", previewPage(webview)],
    [
      "editor/dashboards/preview-page.ts",
      previewPage(webview, { text: "No browser tab.", browser: () => {} }),
    ],
    ["editor/diagnostics/detail.ts", repairPage({ submit: "Next" }, true)],
    [
      "editor/diagnostics/detail.ts",
      repairPage({ finished: true, done: true }),
    ],
    ["editor/diagnostics/detail.ts", logPage("sure")],
    ["editor/diagnostics/detail.ts", logPage("probably")],
    [
      "editor/diagnostics/report-page.ts",
      reportPage(
        "Level: ERROR",
        { name: "github.com/hall/lamp", existing: "", form: "" },
        1,
      ),
    ],
    ["editor/answer/page.ts", whyPage("Home", webview)],
    ["editor/answer/page.ts", tryPage("Home", webview)],
    ["editor/scratchpad/page.ts", scratchPage("Home", webview)],
    [
      "editor/explore/inspection/page.ts",
      entityPage({ ...hall, id: lamp.id, leaves: [lamp], device: false }),
    ],
    ["editor/explore/inspection/page.ts", devicePage()],
    ["editor/explore/xray/graph/layout.ts", graphPage()],
    [
      "editor/explore/xray/graph/layout.ts",
      readingHtml("Hall", "nonce", webview),
    ],
    ["editor/icons/icon-page.ts", iconPage("icons.js", true, webview)],
    ["editor/icons/icon-page.ts", iconPage("icons.js", false, webview)],
  ] as const;
}
