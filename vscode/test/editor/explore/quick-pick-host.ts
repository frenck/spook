import { fakeVscode } from "../../fake-vscode.ts";
export const { window, env } = fakeVscode({
  env: { clipboard: {} },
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
