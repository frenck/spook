import {
  commands,
  env,
  type ExtensionContext,
  type Tab,
  type TextDocument,
  type TextEditor,
  Uri,
  window,
} from "vscode";

import { browserHome } from "../../../connection/browser.ts";
import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import { can } from "../../../protocol/capabilities.ts";
import { mappings, messageOf } from "../../../protocol/values.ts";
import type { ResolveSource } from "../../completion/source.ts";
import { tooOldMessage } from "../../too-old.ts";
import { dashboardSketch, type SketchReason } from "../preview.ts";
import type { End } from "./page-link.ts";
import type { Trust } from "./part-reader.ts";
import { isFile, isTooLarge, PreviewSession } from "./session.ts";
import { readShown, trustIn } from "./shown.ts";

const browser = "workbench.action.browser.open";
const capability = "editor.preview_dashboard";

type OpenPreview = PreviewSession & { tab?: Tab };

export function registerDashboardPreview(
  context: ExtensionContext,
  current: () => Remote | undefined,
  resolve: ResolveSource,
  savedText: (doc: TextDocument) => string | undefined,
) {
  const sketch = dashboardSketch(context, current, resolve);
  const open = new Map<string, OpenPreview>();

  function closeTab({ tab }: OpenPreview) {
    const isThere = window.tabGroups.all.some((group) =>
      group.tabs.some((each) => each === tab),
    );
    if (tab && isThere) void window.tabGroups.close(tab, true);
  }

  // Whether the page can show this, and why not.
  async function reasonFor(
    remote: Remote | undefined,
    doc: TextDocument,
    offset: number,
  ): Promise<SketchReason | true | undefined> {
    if (!remote)
      return {
        text: t(
          "This is a sketch. Connect to Home Assistant and open the preview again to see the real dashboard.",
        ),
      };
    const source = await resolve(doc, offset);
    // The sketch has its own words for a file that is not a dashboard.
    if (source?.kind !== "dashboard" || remote !== current()) return;
    if (!source.data)
      return {
        text: isFile(doc)
          ? t(
              "This is a sketch. Link this folder to the home that is connected to see the real dashboard.",
            )
          : t(
              "This is a sketch. The dashboard belongs to another home than the one that is connected.",
            ),
      };
    if (!can(remote, capability))
      return { text: tooOldMessage("dashboardPreview") };
    try {
      const file = isFile(doc);
      if (isTooLarge(readShown(doc.getText(), { file }).root.value))
        return {
          text: t(
            "This is a sketch. The dashboard is too large to send to Home Assistant for a preview.",
          ),
        };
    } catch {
      // The page says that there is a mistake in it.
    }
    return true;
  }

  async function preview(editor: TextEditor, isOutside = false) {
    const doc = editor.document;
    const remote = current();
    // Without an answer there is still the sketch, only not why it is one.
    const answer = await reasonFor(
      remote,
      doc,
      doc.offsetAt(editor.selection.active),
    ).catch(() => undefined);
    if (doc.isClosed) return;
    if (answer !== true) return sketch.show(editor, answer);
    if (isOutside) return start(editor, remote, openOutside);

    if ((await commands.getCommands(true)).includes(browser))
      try {
        await start(editor, remote, (url) => openTab(editor, url));
        return;
      } catch {
        // Some hosts advertise the browser but cannot open it.
      }
    if (!doc.isClosed) sketch.show(editor, inBrowser(editor));
  }

  const inBrowser = (editor: TextEditor): SketchReason => ({
    text: t(
      "This is a sketch, because there is no browser tab here. A browser shows the real dashboard, and follows what you type.",
    ),
    // The sketch can be there for hours. By then another home can be connected.
    browser: () =>
      void preview(editor, true).catch((error: unknown) =>
        window.showErrorMessage(
          messageOf(error, t("Could not open Home Assistant.")),
        ),
      ),
  });

  async function openTab(editor: TextEditor, url: string) {
    await commands.executeCommand(browser, { url, openToSide: true });
    const tab = window.tabGroups.activeTabGroup.activeTab;
    sketch.clear();
    // The keyboard stays in the YAML.
    await window.showTextDocument(editor.document, {
      viewColumn: editor.viewColumn,
      preview: false,
    });
    return tab;
  }

  async function openOutside(url: string) {
    if (!(await env.openExternal(Uri.parse(url))))
      throw new Error(t("Could not open Home Assistant."));
    return undefined;
  }

  // What runs in the home already. For a file that is what Home Assistant has
  // loaded, and not what is on this computer.
  async function trustedFor(
    doc: TextDocument,
    remote: Remote,
  ): Promise<() => Trust> {
    if (isFile(doc)) {
      const trusted = trustIn(await loaded(remote));
      return () => trusted;
    }
    let before: string | undefined;
    let trusted = trustIn([]);
    return () => {
      const text = savedText(doc);
      if (text !== before) trusted = trustIn(text === undefined ? [] : [text]);
      before = text;
      return trusted;
    };
  }

  // The dashboards that Home Assistant reads from YAML. JSON is YAML as well.
  // One that gives no answer is not trusted, so more has to wait for a yes.
  async function loaded({ client }: Remote): Promise<string[]> {
    const list = await client
      .request<unknown>("lovelace/dashboards/list")
      .catch(() => []);
    const paths = mappings(list)
      .filter(({ mode }) => mode === "yaml")
      .map(({ url_path }) => url_path);
    const configs = await Promise.all(
      [null, ...paths].map((url_path) =>
        client
          .request<unknown>("lovelace/config", { url_path })
          .catch(() => undefined),
      ),
    );
    return configs
      .filter((config) => config !== undefined)
      .map((config) => JSON.stringify(config));
  }

  async function start(
    editor: TextEditor,
    // The home that this dashboard is of. Never another one.
    remote: Remote | undefined,
    show: (url: string) => Promise<Tab | undefined>,
  ) {
    const { document: doc } = editor;
    const base = remote && (await browserHome(remote.home));
    if (!base || remote !== current() || doc.isClosed) return;

    const trusted = await trustedFor(doc, remote);
    if (remote !== current() || doc.isClosed) return;
    const uri = doc.uri.toString();
    // The same draft again: this page takes the place of the one before.
    const before = open.get(uri);
    if (before) {
      before.end("closed");
      closeTab(before);
    }

    const id = crypto.randomUUID().replaceAll("-", "");
    const session: OpenPreview = new PreviewSession({
      id,
      editor,
      trusted,
      ended: (why) => ended(session, editor, why),
    });
    open.set(uri, session);
    try {
      await session.connect(remote);
      if (open.get(uri) !== session) return;
      const url = new URL(`spook-draft-${id}/${session.view()}`, base);
      session.tab = await show(url.href);
    } catch (error) {
      session.end();
      throw error;
    }
  }

  function ended(session: OpenPreview, editor: TextEditor, why?: End) {
    if (open.get(session.uri) === session) open.delete(session.uri);
    // Nothing of a home stays after signing out.
    if (why === "home") closeTab(session);
    if (why !== "unsupported") return;
    closeTab(session);
    sketch.show(editor, {
      text: t(
        "This is a sketch. Spook does not know how to show a draft on this version of Home Assistant.",
      ),
    });
  }

  context.subscriptions.push(
    commands.registerCommand("spook.previewDashboard", () => {
      const editor = window.activeTextEditor;
      if (editor) return preview(editor);
    }),
    {
      dispose: () => {
        for (const session of [...open.values()]) session.end();
      },
    },
  );

  return (home?: string) => {
    sketch.changeHome(home);
    for (const session of [...open.values()])
      session.changeHome(current(), home);
  };
}
