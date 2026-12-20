import { scriptCalls } from "./input-sites.ts";
import { selectorProbe } from "./selector-position.ts";

export function scriptCallSelector(text: string, offset: number) {
  if (!text.includes("script.")) return;
  const probe = selectorProbe(text, offset);
  if (!probe) return;
  for (const { site, inputs } of scriptCalls(probe.text)) {
    if (!inputs) continue;
    for (const [index, pair] of inputs.items.entries()) {
      const position = probe.position(
        pair.key,
        pair.value,
        site.fields[index].id,
      );
      if (position)
        return {
          position,
          action: site.action,
          ...(site.entity && { scriptEntity: site.entity }),
        };
    }
  }
}
