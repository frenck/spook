/**
 * The dashboard bundle of Spook: its cards, card features, badges, icons and
 * dashboard strategies.
 *
 * Loaded on every page, for every user, so it stays small. An element with
 * something heavy behind it loads that with `import()` when it first renders.
 *
 * Every file in `elements/` is one element. They are bundled in here, not
 * loaded later: the features editor reads the list of card features once,
 * when it first loads, and a feature that registers after that is missing
 * from it until the page reloads.
 */
import { loadTranslations, translationKey } from "@spook/shared/localize";
import { isNotLoaded } from "@spook/shared/websocket/command";
import {
  isSettingsNotLoaded,
  subscribeSpookSettings,
} from "@spook/shared/websocket/settings-subscribe";
import { openBrowserDashboard } from "./browser-dashboard";
import { watchCodeEditors } from "./code-editor";
import { startIconProvider } from "./editor-icon-provider";
import { registerIconSets, type IconSetDefinition } from "./icon-loader";
import { watchMenus } from "./open-in-vscode";
import { registerAll, type SpookElementDefinition } from "./registration";

// The dashboard of this browser first: while the address bar holds the root
// address, the frontend could pick its own default and show it. Before this
// runs, only the imports above run, all in one go.
openBrowserDashboard();

// The page of a draft in VS Code, by its address. Early as well: it answers
// for the dashboard on that page, before the frontend asks for it.
const draft = /^\/spook-draft-([a-f0-9]{32})(?:\/|$)/.exec(location.pathname);
if (draft) {
  void import("./draft-preview").then(({ startDraftPreview }) =>
    startDraftPreview(draft[1], { loadTranslations, translationKey }),
  );
}

// Then the icons. An icon the frontend asks for before its set is there
// stays empty until it is drawn again, so every moment counts. Every file in
// `icons/` is one set.
registerIconSets(
  import.meta.glob<IconSetDefinition>("./icons/*.ts", {
    eager: true,
    import: "default",
  }),
);

registerAll(
  import.meta.glob<SpookElementDefinition>("./elements/*.ts", {
    eager: true,
    import: "default",
  }),
);

// Every file in `strategies/` is one strategy: the Spook dashboard, or a
// section of it. Their contents load when a dashboard asks for them.
registerAll(
  import.meta.glob<SpookElementDefinition>("./strategies/*.ts", {
    eager: true,
    import: "default",
  }),
);

// Spook in Home Assistant's code editor. Waits for the first editor, and
// loads the rest only then.
watchCodeEditors();

// And Open in VS Code in the menus of Home Assistant, once somebody is on a
// page that has one.
watchMenus();

// The title and icon of the browser tab, if somebody set them for Spook.
// Last, and loaded on its own: the elements matter more to a page than its
// tab, and the tab waits for the page's connection anyway. With the calls
// to Spook the bundle has already: see `SettingsCalls`.
import("./browser-tab")
  .then(({ startBrowserTab, pageConnection }) => {
    startBrowserTab({
      subscribeSpookSettings,
      isSettingsNotLoaded,
      isNotLoaded,
    });
    return pageConnection().then(({ conn }) => {
      startIconProvider(conn);
      const params = new URLSearchParams(location.search);
      const session = params.get("spook_inspect");
      if (!session || !/^[a-f0-9]{32}$/.test(session)) return;
      return import("./inspection").then(({ inspectPage }) =>
        inspectPage(conn, session),
      );
    });
  })
  .catch(() => {
    // Not loaded, nothing followed: the tab stays Home Assistant's own.
  });
