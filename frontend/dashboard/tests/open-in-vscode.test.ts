import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { watchMenus } from "../src/open-in-vscode";

const follow = vi.fn();
vi.mock("../src/open-in-vscode/menus", () => ({ follow }));

class Page extends HTMLElement {
  lovelace?: { editMode: boolean };
  updates = 0;
  update() {
    this.updates += 1;
  }
}

const pageOf = (tag: string) => {
  if (!customElements.get(tag)) {
    customElements.define(tag, class extends Page {});
  }
  return document.createElement(tag) as Page;
};

const signIn = (admin: boolean) => {
  const home = Object.assign(document.createElement("home-assistant"), {
    hass: { user: { is_admin: admin } },
  });
  document.body.replaceChildren(home);
};

/** An update, and the time the chunk takes to load. */
const update = async (page: Page) => {
  page.update();
  await vi.dynamicImportSettled();
};

beforeEach(() => {
  follow.mockClear();
  signIn(true);
  watchMenus();
});

afterEach(() => {
  document.body.replaceChildren();
});

it.each([
  "ha-automation-editor",
  "ha-automation-picker",
  "ha-script-editor",
  "ha-script-picker",
  "ha-scene-editor",
  "ha-scene-dashboard",
])("follows %s for an administrator", async (tag) => {
  const page = pageOf(tag);
  await customElements.whenDefined(tag);

  await update(page);

  expect(page.updates).toBe(1);
  expect(follow).toHaveBeenCalledExactlyOnceWith(page);
});

it("leaves the page alone for somebody who is no administrator", async () => {
  signIn(false);
  const page = pageOf("ha-automation-editor");

  await update(page);

  expect(page.updates).toBe(1);
  expect(follow).not.toHaveBeenCalled();
});

it("leaves a dashboard alone until somebody edits it", async () => {
  const page = pageOf("hui-root");
  await customElements.whenDefined("hui-root");

  await update(page);
  page.lovelace = { editMode: false };
  await update(page);
  expect(follow).not.toHaveBeenCalled();

  page.lovelace = { editMode: true };
  await update(page);
  expect(follow).toHaveBeenCalledExactlyOnceWith(page);
});

it("does nothing before Home Assistant is there", async () => {
  document.body.replaceChildren();

  await update(pageOf("ha-automation-editor"));

  expect(follow).not.toHaveBeenCalled();
});
