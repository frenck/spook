import { fakeVscode } from "../../fake-vscode.ts";

// Load the real configuration commands against a small in-memory VS Code API.
export const { workspace, window, commands, languages } = fakeVscode();

export const { linkOffer } =
  await import("../../../src/editor/configuration/link-offer.ts");
export const { registerBindings } =
  await import("../../../src/editor/configuration/binding.ts");
