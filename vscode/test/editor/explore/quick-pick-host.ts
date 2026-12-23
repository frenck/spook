import { registerHooks } from "node:module";
const api =
  "data:text/javascript," +
  encodeURIComponent(
    "export class ThemeIcon { constructor(id){this.id=id;} } export const window = {}; export const commands = {}; export const env = {clipboard:{}}; export const QuickPickItemKind = {Separator:-1};",
  );
export const { window, env } = await import(api);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, context);
  },
});
export const { pickDocumentEntity } =
  await import("../../../src/editor/explore/document-entities.ts");
export const { inspectEntity } =
  await import("../../../src/editor/explore/inspection/inspector.ts");
export const { pickEntity } =
  await import("../../../src/editor/explore/entity-picker.ts");
export const { browseXray } =
  await import("../../../src/editor/explore/xray/browser.ts");
export const { searchHome } =
  await import("../../../src/editor/explore/home-picker.ts");
export const { livePages } =
  await import("../../../src/editor/explore/inspection/pages.ts");
hooks.deregister();
