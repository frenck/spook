/**
 * What stands in for a card that the preview does not show: one that is
 * written in another file, or one that waits for a yes. It has the place of
 * that card, so it moves around like it.
 */
import type { Translate } from "./ghost";

interface Config {
  reason: "include" | "held";
  source: string;
}

const tag = "spook-draft-part";

/** The button in here is the only one in the dashboard that does something. */
export const isPartButton = (element: Element): boolean =>
  element instanceof HTMLButtonElement && !!element.closest(tag);

export const definePart = (translate: Translate, allow: () => void): void => {
  class SpookDraftPart extends HTMLElement {
    public hass?: unknown;

    public setConfig({ reason, source }: Config): void {
      const add = (name: string, text: string, style = "") => {
        const element = document.createElement(name);
        element.textContent = text;
        element.style.cssText = style;
        this.append(element);
        return element;
      };
      this.style.cssText =
        "display:block;box-sizing:border-box;padding:12px 16px;" +
        "border:2px dashed var(--divider-color);border-radius:12px;" +
        "color:var(--primary-text-color);background:var(--card-background-color)";
      this.replaceChildren();

      if (reason === "held") {
        add("strong", translate("part_held"));
        add("p", translate("held"), "margin:4px 0 8px");
        add(
          "button",
          translate("show"),
          "font:inherit;font-weight:500;padding:5px 12px;cursor:pointer;" +
            "border:1px solid;border-radius:16px;background:none;" +
            "color:var(--primary-color)",
        ).onclick = allow;
        return;
      }
      add("strong", translate("part_include"));
      if (source) {
        add("code", source, "display:block;overflow-wrap:anywhere");
      }
    }

    public getCardSize(): number {
      return 1;
    }

    public getGridOptions(): object {
      return { columns: 12, rows: "auto" };
    }
  }

  if (!customElements.get(tag)) {
    customElements.define(tag, SpookDraftPart);
  }
};
