/**
 * The canary for Spook in Home Assistant's code editor.
 *
 * Spook enriches the code editor from the outside, through names of Home
 * Assistant's frontend that are no public API. When one goes, Spook stops
 * without a word: it checks every name before it uses it, so the editor
 * never breaks. This makes the silence loud. It reads the frontend's source
 * on GitHub, and runs the CodeMirror versions that source pins, and fails
 * on anything Spook leans on that is gone or behaves differently.
 *
 * Every check says why Spook needs it. The list is what Spook depends on.
 *
 * No browser: the CodeMirror parts that matter run in Node.js. Those are
 * installed into a temporary directory, so Spook does not depend on them.
 *
 * `HOME_ASSISTANT_FRONTEND_REF` picks the branch, tag or commit of
 * home-assistant/frontend. `dev` by default.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/* eslint-disable @typescript-eslint/no-explicit-any -- CodeMirror is
   installed when this runs, its types are not there to import. */

const REF = process.env.HOME_ASSISTANT_FRONTEND_REF || "dev";

const CODEMIRROR_PACKAGES = [
  "@codemirror/autocomplete",
  "@codemirror/lint",
  "@codemirror/state",
  "@codemirror/view",
];

interface LoadedCodeMirror {
  packages: Record<string, any>;
  // The types of `@codemirror/lint`, for what only a browser draws.
  lintTypes: string;
}

interface Check {
  what: string;
  why: string;
  check: () => void | Promise<void>;
}

const sources = new Map<string, Promise<string>>();

/** A file of home-assistant/frontend, fetched once. */
function frontendFile(path: string): Promise<string> {
  let source = sources.get(path);
  if (!source) {
    const url = `https://raw.githubusercontent.com/home-assistant/frontend/${REF}/${path}`;
    source = fetch(url).then((response) => {
      if (!response.ok) {
        throw new Error(`${path}: ${response.status} from GitHub`);
      }
      return response.text();
    });
    sources.set(path, source);
  }
  return source;
}

const EDITOR = "src/components/ha-code-editor.ts";
const RESOURCES = "src/resources/codemirror.ts";
const STYLES = "src/resources/styles.ts";
const COLORS = "src/resources/theme/color/color.globals.ts";
const SEMANTIC_COLORS = "src/resources/theme/color/semantic.globals.ts";
const CORE_COLORS = "src/resources/theme/color/core.globals.ts";

// Spook's table of the default theme's colours for the editor, read as
// text: the canary runs in Node.js, without the bundle's imports.
const SPOOK_THEME = new URL(
  "../dashboard/src/code-editor/theme.ts",
  import.meta.url,
);

/** The `"name": "value"` pairs of one look in Spook's table. */
function spookDefaultTheme(mode: "light" | "dark"): Map<string, string> {
  const source = readFileSync(SPOOK_THEME, "utf8");
  const block = new RegExp(
    `^ {2}${mode}: \\{\\n([\\s\\S]*?)^ {2}\\},`,
    "m",
  ).exec(source.slice(source.indexOf("DEFAULT_THEME_STYLES")))?.[1];
  expect(block, `no ${mode} look in the table of theme.ts`);
  return new Map(
    [...block.matchAll(/^ {4}"([\w-]+)": "([^"]+)",/gm)].map(
      ([, name, value]) => [name, value],
    ),
  );
}

/** The custom properties of a `css` block the frontend exports, by name. */
async function cssVariables(
  path: string,
  name: string,
): Promise<Map<string, string>> {
  const source = await frontendFile(path);
  const start = source.indexOf(`export const ${name} = css\``);
  expect(start !== -1, `${path} has no ${name}`);
  const block = source.slice(start, source.indexOf("`;", start));
  return new Map(
    [...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, key, value]) => [
      key,
      value.trim(),
    ]),
  );
}

/** A value with every `var()` filled in from the variables, as deep as it goes. */
function resolve(value: string, variables: Map<string, string>): string {
  const reference = /^var\(--([\w-]+)\)$/.exec(value)?.[1];
  const next = reference === undefined ? undefined : variables.get(reference);
  return next === undefined ? value : resolve(next, variables);
}

/** `#rrggbb` as `r, g, b`, the way Home Assistant makes the `rgb-` twins. */
function hexToRgb(hex: string): string | undefined {
  const digits = /^#([\da-f]{6})$/i.exec(hex)?.[1];
  return digits
    ?.match(/../g)
    ?.map((pair) => parseInt(pair, 16))
    .join(", ");
}

/** The fallback a `var(--name, fallback)` of the editor's styles gives. */
function editorFallback(source: string, name: string): string | undefined {
  const fallback = new RegExp(
    `var\\(--${name},\\s*(var\\(--[\\w-]+(?:,[^)]*)?\\)|[^)]+)\\)`,
  ).exec(source)?.[1];
  // Only the variable of a nested fallback: its own fallback is for a page
  // that lacks it, and Spook sets it.
  return fallback?.replace(/^var\((--[\w-]+),[^)]*\)$/, "var($1)");
}

function expect(condition: unknown, failure: string): asserts condition {
  if (!condition) {
    throw new Error(failure);
  }
}

/**
 * The body of a class member, by its name. Home Assistant's source is
 * formatted by Prettier: a member starts on two spaces and ends on a line
 * with a closing brace on two spaces.
 */
function member(source: string, name: string): string | undefined {
  const start = new RegExp(
    `^ {2}(?:(?:public|private|protected|override|async|static) )*${name}\\(`,
    "m",
  ).exec(source);
  if (!start) {
    return undefined;
  }
  const end = source.indexOf("\n  }\n", start.index);
  return end === -1 ? undefined : source.slice(start.index, end);
}

/** What a module re-exports from a package: `export { a, b } from "x"`. */
function reExports(source: string, from: string): string[] {
  const names: string[] = [];
  const pattern = /export\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g;
  for (const [, list, module] of source.matchAll(pattern)) {
    if (module === from) {
      names.push(...list.split(",").map((name) => name.trim()));
    }
  }
  return names;
}

/**
 * The CodeMirror packages at the versions the frontend pins, installed into
 * a temporary directory and loaded the way a bundler would: one copy of
 * each, ES modules all of them. Two copies of `@codemirror/state` refuse
 * each other, exactly like in the browser.
 */
async function loadCodeMirror(): Promise<LoadedCodeMirror> {
  const manifest = JSON.parse(await frontendFile("package.json"));
  const pinned = CODEMIRROR_PACKAGES.map((name) => {
    const version = manifest.dependencies?.[name];
    expect(version, `package.json pins no ${name}`);
    return { name, version };
  });

  const directory = mkdtempSync(join(tmpdir(), "spook-code-editor-"));
  try {
    execFileSync(
      "npm",
      [
        "install",
        "--prefix",
        directory,
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--no-package-lock",
        "--silent",
        ...pinned.map(({ name, version }) => `${name}@${version}`),
      ],
      { stdio: "inherit" },
    );

    // A version range would install something else than the frontend ships.
    for (const { name, version } of pinned) {
      const installed = JSON.parse(
        readFileSync(
          join(directory, "node_modules", name, "package.json"),
          "utf8",
        ),
      ).version;
      expect(
        installed === version,
        `${name}: pinned ${version}, installed ${installed}`,
      );
      console.log(`${name} ${installed}`);
    }

    const entry = join(directory, "entry.mjs");
    writeFileSync(
      entry,
      CODEMIRROR_PACKAGES.map(
        (name, index) => `export * as package${index} from "${name}";`,
      ).join("\n"),
    );
    const loaded = await import(pathToFileURL(entry).href);
    return {
      packages: Object.fromEntries(
        CODEMIRROR_PACKAGES.map((name, index) => [
          name,
          loaded[`package${index}`],
        ]),
      ),
      lintTypes: readFileSync(
        join(directory, "node_modules/@codemirror/lint/dist/index.d.ts"),
        "utf8",
      ),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

let codemirror: Promise<LoadedCodeMirror> | undefined;
const loadOnce = () => (codemirror ??= loadCodeMirror());
const pkg = async (name: string) => (await loadOnce()).packages[name];

const CHECKS: Check[] = [
  // Home Assistant's code editor: src/components/ha-code-editor.ts.
  {
    what: "`ha-code-editor` is a custom element with an `update` method",
    why: "Spook waits for the tag and wraps `update` of its class: that is the hook.",
    async check() {
      const source = await frontendFile(EDITOR);
      expect(
        source.includes('@customElement("ha-code-editor")'),
        'no @customElement("ha-code-editor")',
      );
      expect(member(source, "update"), "no update() on the class");
    },
  },
  {
    what: "`codemirror` is the editor's public `EditorView`",
    why: "Spook reads the view from it, and everything of CodeMirror it needs from the view.",
    async check() {
      const source = await frontendFile(EDITOR);
      expect(
        /^ {2}public codemirror\??: EditorView;/m.test(source),
        "no `public codemirror?: EditorView`",
      );
    },
  },
  {
    what: "`_loadedCodeMirror` holds `src/resources/codemirror`",
    why: "`setDiagnostics` is only reachable through this private field.",
    async check() {
      const source = await frontendFile(EDITOR);
      expect(
        /\bthis\._loadedCodeMirror \?\?= await import\("\.\.\/resources\/codemirror"\)/.test(
          source,
        ),
        "`_loadedCodeMirror` is no longer the import of ../resources/codemirror",
      );
    },
  },
  {
    what: "`mode` and `readOnly` are properties of the editor",
    why: "Spook hints only in an editor in `yaml` or `jinja2` mode that can be edited.",
    async check() {
      const source = await frontendFile(EDITOR);
      expect(/^ {2}@property\(\) public mode\b/m.test(source), "no `mode`");
      expect(
        /^ {2}@property\([^)]*\) public readOnly\b/m.test(source),
        "no `readOnly`",
      );
    },
  },
  {
    what: "`toolbarItems` and `hasToolbar` are properties, and the page's items go on the toolbar",
    why: "Spook's Format and Problems buttons are items of `toolbarItems`. Read once, on each update, and the buttons would not show.",
    async check() {
      const source = await frontendFile(EDITOR);
      expect(
        /^ {2}public toolbarItems\?: \(HaIconButtonToolbarItem \| string\)\[\];/m.test(
          source,
        ),
        "no `toolbarItems?: (HaIconButtonToolbarItem | string)[]`",
      );
      expect(
        /^ {2}public hasToolbar = true;/m.test(source),
        "no `hasToolbar`, on by default",
      );
      const buttons = member(source, "_updateToolbarButtons");
      expect(
        buttons?.includes("...(this.toolbarItems ?? [])"),
        "`_updateToolbarButtons` no longer puts `toolbarItems` on the toolbar",
      );
      expect(
        /changedProps\.has\("toolbarItems"\)/.test(source),
        "a change of `toolbarItems` no longer redraws the toolbar",
      );
    },
  },
  {
    what: "`setYamlError` sets its diagnostic with `setDiagnostics`",
    why: "Spook keeps what others set with `setDiagnostics` next to its own. Another way, and Spook would wipe the YAML error.",
    async check() {
      const body = member(await frontendFile(EDITOR), "setYamlError");
      expect(body, "no setYamlError()");
      expect(
        /\bthis\._loadedCodeMirror\.setDiagnostics\(/.test(body),
        "setYamlError() no longer calls setDiagnostics()",
      );
    },
  },
  {
    what: "The editor binds `lintKeymap` of its own CodeMirror",
    why: "The Problems button opens the lint panel with the command of that keymap. Without it bound, the editor has no lint panel to open.",
    async check() {
      expect(
        /\.\.\.this\._loadedCodeMirror\.lintKeymap\b/.test(
          await frontendFile(EDITOR),
        ),
        "the keymap of the editor no longer has `lintKeymap`",
      );
    },
  },
  {
    what: "The editor has no CodeMirror `linter`",
    why: "A linter replaces every diagnostic on each run, Spook's too. Spook would need another way in.",
    async check() {
      for (const path of [EDITOR, RESOURCES]) {
        expect(
          !/\blinter\(/.test(await frontendFile(path)),
          `${path} uses linter()`,
        );
      }
    },
  },
  {
    what: "`autocompletion` gets core's completion sources as `override`",
    why: "Spook's completions are to go into that array, next to core's.",
    async check() {
      expect(
        /autocompletion\(\{\s*override: /.test(await frontendFile(EDITOR)),
        "no autocompletion({ override: ... })",
      );
    },
  },

  // What the editor loads: src/resources/codemirror.ts.
  {
    what: "`setDiagnostics` is exported, from `@codemirror/lint`",
    why: "Spook sends its diagnostics with it, and tells Home Assistant's apart by its effect.",
    async check() {
      const names = reExports(
        await frontendFile(RESOURCES),
        "@codemirror/lint",
      );
      expect(
        names.includes("setDiagnostics"),
        "setDiagnostics is not exported",
      );
    },
  },
  {
    what: "`lintKeymap` is exported, from `@codemirror/lint`",
    why: "`openLintPanel` is not exported: the Problems button takes it from that keymap.",
    async check() {
      const names = reExports(
        await frontendFile(RESOURCES),
        "@codemirror/lint",
      );
      expect(names.includes("lintKeymap"), "lintKeymap is not exported");
    },
  },
  {
    what: "`autocompletion` is exported, from `@codemirror/autocomplete`",
    why: "Spook's completions ride on the editor's own autocompletion.",
    async check() {
      const names = reExports(
        await frontendFile(RESOURCES),
        "@codemirror/autocomplete",
      );
      expect(
        names.includes("autocompletion"),
        "autocompletion is not exported",
      );
    },
  },
  {
    what: "The editor modes are still called `yaml` and `jinja2`",
    why: "Spook reads the mode by those names.",
    async check() {
      const langs = /export const langs = \{([^}]*)\}/.exec(
        await frontendFile(RESOURCES),
      )?.[1];
      expect(langs, "no `langs`");
      expect(/\byaml\b:/.test(langs), "no yaml mode");
      expect(/\bjinja2\b:/.test(langs), "no jinja2 mode");
    },
  },

  // The rest of the frontend.
  {
    what: "`home-assistant` is a custom element with a public `hass`",
    why: "Spook takes `hass` from it, for the domains and its strings.",
    async check() {
      const layout = await frontendFile("src/layouts/home-assistant.ts");
      expect(
        layout.includes('@customElement("home-assistant")'),
        'no @customElement("home-assistant")',
      );

      // The property comes from the base class, through the mixins of
      // `HassElement`.
      expect(
        /\bextends\b[^{]*\bHassElement\b/.test(layout),
        "`home-assistant` no longer extends HassElement",
      );
      expect(
        /\bextends\s+ext\(HassBaseEl\b/.test(
          await frontendFile("src/state/hass-element.ts"),
        ),
        "HassElement no longer builds on HassBaseEl",
      );
      expect(
        /^ {2}@property\(\{ attribute: false \}\) public hass\?: HomeAssistant;/m.test(
          await frontendFile("src/state/hass-base-mixin.ts"),
        ),
        "HassBaseEl has no `public hass?: HomeAssistant`",
      );
    },
  },

  // The colours of the editor: src/resources/theme/.
  {
    what: "The editor still reads every colour Spook sets for its theme and mode",
    why: "Spook colours the editor alone by setting those custom properties on it. One the editor no longer reads, and that colour stays the page's.",
    async check() {
      const sources = (
        await Promise.all([EDITOR, RESOURCES, STYLES].map(frontendFile))
      ).join("\n");
      for (const mode of ["light", "dark"] as const) {
        for (const name of spookDefaultTheme(mode).keys()) {
          expect(
            sources.includes(`var(--${name}`),
            `the editor no longer reads --${name}`,
          );
        }
      }
    },
  },
  {
    what: "Spook's table of the default theme for the editor matches Home Assistant's, light and dark",
    why: "With another mode or theme picked for the editor, Spook sets Home Assistant's default colours itself. A colour Home Assistant changed would make the editor look off.",
    async check() {
      const light = new Map([
        ...(await cssVariables(CORE_COLORS, "coreColorStyles")),
        ...(await cssVariables(SEMANTIC_COLORS, "semanticColorStyles")),
        ...(await cssVariables(COLORS, "colorStyles")),
      ]);
      const darkOnly = new Map([
        ...(await cssVariables(SEMANTIC_COLORS, "darkSemanticColorStyles")),
        ...(await cssVariables(COLORS, "darkColorStyles")),
      ]);
      const dark = new Map([...light, ...darkOnly]);
      const resources = await frontendFile(RESOURCES);

      const wrong: string[] = [];
      for (const [mode, variables] of [
        ["light", light],
        ["dark", dark],
      ] as const) {
        for (const [name, spook] of spookDefaultTheme(mode)) {
          let expected: string | undefined;
          if (
            name.startsWith("rgb-") &&
            mode === "dark" &&
            !darkOnly.has(name) &&
            darkOnly.has(name.slice("rgb-".length))
          ) {
            // Made of the dark colour by Home Assistant, the light one's
            // twin no longer holds.
            expected = hexToRgb(
              resolve(darkOnly.get(name.slice("rgb-".length))!, dark),
            );
          } else if (variables.has(name)) {
            expected = resolve(variables.get(name)!, variables);
          } else {
            // Not in the theme: what the editor falls back to.
            expected = editorFallback(resources, name);
          }

          if (expected?.toLowerCase() !== spook.toLowerCase()) {
            wrong.push(
              `${mode} --${name}: Spook has ${spook}, Home Assistant ${expected}`,
            );
          }
        }
      }
      expect(!wrong.length, wrong.join("\n   "));
    },
  },

  // CodeMirror, at the versions the frontend pins, running.
  {
    what: "`EditorView.scrollIntoView` makes a `StateEffect`, `EditorView.updateListener` is there",
    why: "Spook gets `StateEffect.appendConfig` that way, Home Assistant does not export it, and listens to every update.",
    async check() {
      const { EditorView } = await pkg("@codemirror/view");
      const { StateEffect } = await pkg("@codemirror/state");
      expect(
        EditorView.scrollIntoView(0).constructor === StateEffect,
        "scrollIntoView() is no StateEffect",
      );
      expect(
        typeof StateEffect.appendConfig?.of === "function",
        "no StateEffect.appendConfig",
      );
      expect(
        typeof EditorView.updateListener?.of === "function",
        "no EditorView.updateListener",
      );
    },
  },
  {
    what: "The first effect of `setDiagnostics` carries the list as it was given, and its `type`",
    why: "Spook picks Home Assistant's diagnostics out of that effect, to keep them. It tells that effect apart by its `type`, a field of CodeMirror's own: without it, Spook stays out.",
    async check() {
      const { EditorState } = await pkg("@codemirror/state");
      const { setDiagnostics, setDiagnosticsEffect } =
        await pkg("@codemirror/lint");
      const list = [{ from: 0, to: 1, severity: "error", message: "x" }];
      const [first] = setDiagnostics(
        EditorState.create({ doc: "x" }),
        list,
      ).effects;
      expect(
        first?.is(setDiagnosticsEffect),
        "the first effect is another one",
      );
      expect(first.value === list, "the effect holds another list");
      expect(
        first.type === setDiagnosticsEffect && first.is(first.type),
        "the effect no longer has its type in `.type`",
      );
    },
  },
  {
    what: "On a state without lint, `setDiagnostics` appends the lint extension, its state field first",
    why: "Spook reads the diagnostics already in an editor from that field: `forEachDiagnostic` is not exported.",
    async check() {
      const { EditorState, StateEffect, StateField } =
        await pkg("@codemirror/state");
      const { setDiagnostics } = await pkg("@codemirror/lint");
      const appended = setDiagnostics(EditorState.create(), []).effects.find(
        (effect: any) => effect.is(StateEffect.appendConfig),
      )?.value;
      expect(appended, "no appendConfig effect");
      expect(
        appended[0] instanceof StateField,
        "the first part is no StateField",
      );
    },
  },
  {
    what: "The lint field holds decorations with `spec.diagnostics`, the same objects",
    why: "Spook puts a diagnostic cut in pieces back together by its object, and its range from the pieces.",
    async check() {
      const { EditorState, StateEffect } = await pkg("@codemirror/state");
      const { setDiagnostics } = await pkg("@codemirror/lint");

      // Two that overlap, so the first is cut in pieces.
      const wide = { from: 0, to: 10, severity: "error", message: "wide" };
      const narrow = { from: 3, to: 5, severity: "info", message: "narrow" };
      let state = EditorState.create({ doc: "0123456789" });
      state = state.update(setDiagnostics(state, [wide, narrow])).state;

      const field = setDiagnostics(EditorState.create(), []).effects.find(
        (effect: any) => effect.is(StateEffect.appendConfig),
      )?.value?.[0];
      const held = field && state.field(field, false)?.diagnostics;
      expect(typeof held?.between === "function", "no `diagnostics` range set");

      // The way `diagnosticsInEditor` in enrich.ts reads them.
      const found = new Map<object, { from: number; to: number }>();
      held.between(
        0,
        state.doc.length,
        (from: number, to: number, decoration: any) => {
          for (const diagnostic of decoration.spec?.diagnostics ?? []) {
            const seen = found.get(diagnostic);
            found.set(diagnostic, {
              from: Math.min(from, seen?.from ?? from),
              to: Math.max(to, seen?.to ?? to),
            });
          }
        },
      );
      for (const diagnostic of [wide, narrow]) {
        const range = found.get(diagnostic);
        expect(range, `"${diagnostic.message}" is not in spec.diagnostics`);
        expect(
          range.from === diagnostic.from && range.to === diagnostic.to,
          `"${diagnostic.message}" reads back as ${range.from} to ${range.to}`,
        );
      }
    },
  },
  {
    what: "`lintKeymap` binds `openLintPanel` to Mod-Shift-m, and it opens the panel",
    why: "The Problems button finds the command by that key, and runs it on the editor's view.",
    async check() {
      const { EditorState, StateEffect } = await pkg("@codemirror/state");
      const { lintKeymap, openLintPanel, setDiagnostics } =
        await pkg("@codemirror/lint");

      // The way `lintPanelOpener` in problems-button.ts finds it.
      const run = lintKeymap.find(
        (binding: any) => binding?.key === "Mod-Shift-m",
      )?.run;
      expect(run === openLintPanel, "Mod-Shift-m runs another command");

      // Opening one draws it, which takes a browser. What it dispatches is
      // not: a state with the panel in its lint field.
      let state = EditorState.create({ doc: "x" });
      state = state.update(
        setDiagnostics(state, [
          { from: 0, to: 1, severity: "error", message: "x" },
        ]),
      ).state;
      const view = {
        state,
        dispatch(transaction: any) {
          this.state = this.state.update(transaction).state;
        },
        plugin: () => null,
      };
      run(view);
      const field = setDiagnostics(EditorState.create(), []).effects.find(
        (effect: any) => effect.is(StateEffect.appendConfig),
      )?.value?.[0];
      expect(
        view.state.field(field, false)?.panel,
        "the lint panel did not open",
      );
    },
  },
  {
    what: "A diagnostic has a `source` and `actions` with `apply(view, from, to)`",
    why: "Spook marks its own by the source, and its Replace button is an action.",
    async check() {
      // Drawn in a browser only, so read from the types of the package.
      const types = (await loadOnce()).lintTypes;
      expect(/^\s+source\?: string;/m.test(types), "no `source`");
      expect(
        /^\s+actions\?: readonly Action\[\];/m.test(types),
        "no `actions`",
      );
      expect(
        /apply: \(view: EditorView, from: number, to: number\) => void;/.test(
          types,
        ),
        "no `apply(view, from, to)`",
      );
    },
  },
  {
    what: "A completion source pushed into `override` after the editor exists is asked",
    why: "Spook's completions are to be pushed into core's array: `override` has to stay that array, not a copy.",
    async check() {
      const { EditorState } = await pkg("@codemirror/state");
      const { autocompletion, completionStatus } = await pkg(
        "@codemirror/autocomplete",
      );
      const core: unknown[] = [];
      const state = EditorState.create({
        extensions: autocompletion({ override: core }),
      });
      const type = () =>
        state.update({
          changes: { from: 0, insert: "a" },
          userEvent: "input.type",
        }).state;

      expect(
        completionStatus(type()) === null,
        "a completion without any source",
      );
      core.push(() => null);
      expect(
        completionStatus(type()) === "pending",
        "the pushed source is not asked",
      );
    },
  },
];

let failed = 0;
console.log(
  `Spook in the code editor, against home-assistant/frontend@${REF}\n`,
);
for (const { what, why, check } of CHECKS) {
  try {
    await check();
    console.log(`✅ ${what}`);
  } catch (error) {
    failed += 1;
    console.log(
      `❌ ${what}\n   ${(error as Error).message}\n   Why it matters: ${why}`,
    );
  }
}

if (failed) {
  console.log(
    `\n${failed} of ${CHECKS.length} failed. Spook stays out of the code editor where they fail.`,
  );
  process.exit(1);
}
console.log(`\nAll ${CHECKS.length} hold.`);
