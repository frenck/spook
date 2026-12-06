/**
 * The dialog of `list-dialog.ts`, in a chunk of its own: see there.
 *
 * Plain DOM on purpose, like the ghost: a chunk that imported Lit would
 * import it from the entry, and load a second copy of the whole bundle.
 * Only types come in from elsewhere.
 */
import type { ListIcon, ListRow, ListView } from "./list-dialog";

export interface ShownList {
  /** Draws the list again, when what it says changed. */
  update(view: ListView): void;
  close(): void;
}

const STYLES = `
  dialog {
    box-sizing: border-box;
    width: min(400px, calc(100vw - 32px));
    max-height: min(560px, calc(100vh - 64px));
    padding: 0;
    border: none;
    border-radius: var(--ha-dialog-border-radius, 24px);
    background: var(
      --ha-dialog-surface-background,
      var(--mdc-theme-surface, var(--card-background-color, white))
    );
    color: var(--primary-text-color);
    box-shadow: var(--ha-card-box-shadow, 0 8px 32px rgb(0 0 0 / 30%));
  }
  dialog[open] {
    display: flex;
    flex-direction: column;
  }
  dialog::backdrop {
    background: var(--ha-dialog-scrim-color, rgb(0 0 0 / 32%));
  }
  header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 16px 12px 8px 24px;
  }
  h2 {
    flex: 1;
    margin: 0;
    font-size: var(--ha-font-size-xl, 20px);
    font-weight: var(--ha-font-weight-normal, 400);
    line-height: var(--ha-line-height-condensed, 1.2);
  }
  button {
    font: inherit;
    color: inherit;
    background: none;
    border: none;
    cursor: pointer;
  }
  .close {
    display: flex;
    padding: 8px;
    border-radius: 50%;
    color: var(--secondary-text-color);
  }
  .body {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
  }
  ul {
    flex: 1;
    overflow-y: auto;
    margin: 0;
    padding: 0 8px;
    list-style: none;
  }
  .row {
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 16px;
    width: 100%;
    min-height: 48px;
    padding: 4px 16px;
    border-radius: 12px;
    text-align: start;
  }
  .row-icon {
    display: flex;
    color: var(--state-icon-color, var(--secondary-text-color));
  }
  .row-icon svg {
    width: 24px;
    height: 24px;
    fill: currentColor;
  }
  .name {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .state {
    /* On a phone, a long state gives way before the name does. */
    max-width: 50%;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--secondary-text-color);
    white-space: nowrap;
  }
  .close:hover,
  .row:hover,
  .details:hover {
    background: var(--secondary-background-color, rgb(0 0 0 / 6%));
  }
  .close:focus-visible,
  .row:focus-visible,
  .details:focus-visible {
    outline: 2px solid var(--primary-color);
    outline-offset: -2px;
  }
  .empty {
    margin: 8px 24px 16px;
    color: var(--secondary-text-color);
  }
  footer {
    display: flex;
    justify-content: flex-end;
    padding: 8px 16px 16px;
  }
  .details {
    padding: 8px 16px;
    border-radius: 20px;
    /* The primary colour of the default theme is 3.1 to 1 on white. */
    color: var(--ha-color-text-link, var(--primary-color));
    font-weight: var(--ha-font-weight-medium, 500);
  }
`;

const element = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] => {
  const created = document.createElement(tag);
  if (className) {
    created.className = className;
  }
  if (text !== undefined) {
    created.textContent = text;
  }
  return created;
};

const drawIcon = (icon: ListIcon, view: ListView): Element => {
  let drawn: HTMLElement | SVGSVGElement;

  if ("stateObj" in icon) {
    drawn = Object.assign(document.createElement("ha-state-icon"), {
      hass: view.hass,
      stateObj: icon.stateObj,
    });
  } else if ("icon" in icon) {
    drawn = Object.assign(document.createElement("ha-icon"), {
      icon: icon.icon,
    });
  } else {
    const svgNamespace = "http://www.w3.org/2000/svg";
    drawn = document.createElementNS(svgNamespace, "svg");
    drawn.setAttribute("viewBox", "0 0 24 24");
    drawn.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(svgNamespace, "path");
    path.setAttribute("d", icon.path);
    drawn.append(path);
  }

  if (icon.colour) {
    drawn.style.color = icon.colour;
  }

  const holder = element("span", "row-icon");
  holder.append(drawn);
  return holder;
};

/** What a redraw would show, to skip one that shows the same. */
const signature = (view: ListView): string =>
  JSON.stringify([
    view.title,
    view.empty,
    view.footer?.label,
    view.rows.map((row) => [
      row.key,
      Boolean(row.select),
      row.name,
      row.state,
      row.icon,
    ]),
  ]);

/** The key of the button under the list, which no row has. */
const FOOTER = "\u0000footer";

export const showList = (
  root: HTMLElement | DocumentFragment,
  view: ListView,
  closed: () => void,
): ShownList => {
  const dialog = element("dialog", "spook-list");
  dialog.setAttribute("aria-labelledby", "spook-list-title");

  const style = element("style");
  style.textContent = STYLES;

  const header = element("header");
  const title = element("h2");
  title.id = "spook-list-title";
  const closeButton = element("button", "close");
  closeButton.append(
    Object.assign(document.createElement("ha-icon"), { icon: "mdi:close" }),
  );
  header.append(title, closeButton);

  const body = element("div", "body");
  dialog.append(style, header, body);

  let done = false;
  const finish = () => {
    if (done) {
      return;
    }

    done = true;
    if (dialog.open) {
      dialog.close();
    }
    dialog.remove();
    closed();
  };

  // Closes the list first: Home Assistant's dialog goes on top of the page.
  const selecting = (select: () => void) => () => {
    finish();
    select();
  };

  const drawRow = (row: ListRow): HTMLLIElement => {
    const item = element("li");
    const line = row.select ? element("button", "row") : element("div", "row");
    line.dataset.key = row.key;
    line.append(drawIcon(row.icon, view), element("span", "name", row.name));
    if (row.state) {
      line.append(element("span", "state", row.state));
    }
    if (row.select) {
      // What the row does now, not what it did when it was drawn.
      line.addEventListener("click", () => {
        const select = view.rows.find((now) => now.key === row.key)?.select;
        if (select) {
          selecting(select)();
        }
      });
    }

    item.append(line);
    return item;
  };

  let drawn = "";
  const draw = (next: ListView) => {
    view = next;
    // Not part of the signature: it changes with the language only.
    closeButton.setAttribute("aria-label", view.closeLabel);

    const now = signature(view);
    if (now === drawn) {
      return;
    }
    drawn = now;

    // A redraw would drop the focus of somebody on the keyboard: it goes
    // back to the same row, wherever that is now, or to the close button
    // when the row is gone.
    const active = (root as ShadowRoot).activeElement;
    const focused =
      active instanceof HTMLElement && body.contains(active)
        ? (active.dataset.key ?? "")
        : undefined;

    title.textContent = view.title;

    const parts: HTMLElement[] = [];
    if (view.rows.length) {
      const list = element("ul");
      list.append(...view.rows.map(drawRow));
      parts.push(list);
    } else {
      parts.push(element("p", "empty", view.empty ?? ""));
    }

    if (view.footer) {
      const footer = element("footer");
      const details = element("button", "details", view.footer.label);
      details.dataset.key = FOOTER;
      details.addEventListener("click", () => {
        if (view.footer) {
          selecting(view.footer.select)();
        }
      });
      footer.append(details);
      parts.push(footer);
    }
    // A long list stays where it was scrolled to.
    const scrolled = body.querySelector("ul")?.scrollTop ?? 0;
    body.replaceChildren(...parts);
    const redrawn = body.querySelector("ul");
    if (redrawn) {
      redrawn.scrollTop = scrolled;
    }

    if (focused !== undefined) {
      const again = [...body.querySelectorAll("button")].find(
        (button) => button.dataset.key === focused,
      );
      (again ?? closeButton).focus();
    }
  };

  closeButton.addEventListener("click", finish);
  // Escape closes the dialog by itself.
  dialog.addEventListener("close", finish);
  // A click on the backdrop lands on the dialog itself, not its content.
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) {
      finish();
    }
  });

  draw(view);
  root.append(dialog);
  dialog.showModal();

  return { update: draw, close: finish };
};
