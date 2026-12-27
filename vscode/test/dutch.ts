import type { TestContext } from "node:test";

import dutch from "../l10n/bundle.l10n.nl.json" with { type: "json" };
import { initializeTranslations } from "../src/i18n.ts";

export function useDutch(context: TestContext) {
  function install(language: string, bundle: Record<string, string>) {
    initializeTranslations(language, {
      bundle,
      t: (key: string, ...args: (string | number)[]) =>
        (bundle[key] ?? key).replace(/\{(\d+)\}/g, (_, index) =>
          String(args[index]),
        ),
    } as Parameters<typeof initializeTranslations>[1]);
  }
  install("nl", dutch);
  context.after(() => install("en", {}));
}
