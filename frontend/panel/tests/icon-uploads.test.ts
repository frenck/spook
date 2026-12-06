import type { LocalIconCleaned } from "@spook/shared/websocket/local-icons-clean";
import { flushPromises } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  isIconName,
  nameTaken,
  partColor,
  pickFiles,
  saveProblemKey,
  UPLOAD_MOST,
} from "../src/icon-uploads";
import {
  homeAssistant,
  homeAssistantIcons,
  mountPanel,
} from "./home-assistant";

/** A string of the panel, the way the fake Home Assistant writes it. */
const text = (key: string, values?: Record<string, unknown>) => {
  const full = `component.spook.config_panel.${key}`;
  return values ? `<${full} ${JSON.stringify(values)}>` : `<${full}>`;
};

const svgFile = (name: string, size = 100, type = "image/svg+xml") =>
  new File(["<svg/>".padEnd(size, " ")], name, { type });

const CLEANED: LocalIconCleaned = {
  name: "lamp",
  taken: false,
  icon: {
    path: "M4 4H20V20H4Z",
    viewBox: "0 0 24 24",
    fitted: true,
    size: 120,
    notes: [{ code: "fitted", placeholders: {} }],
    original: [{ path: "M0 0H24V24H0Z", color: "#ff0000", opacity: 1 }],
  },
};

const REFUSED: LocalIconCleaned = {
  name: "label",
  taken: false,
  refused: {
    code: "text",
    placeholders: {},
    message: "It has text in it.",
  },
};

/** A Home Assistant with one icon, a file it cannot use, and answers. */
const withFolder = () => {
  const home = homeAssistant();
  home.state.localIcons = {
    folder: "spook/icons",
    folder_exists: true,
    icons: [
      { name: "boat", path: "M2 20h20z", viewBox: "0 0 24 24" },
      {
        name: "sail-boat",
        path: "M2 20h20z",
        viewBox: "0 0 24 24",
        aliases: ["yacht"],
      },
    ],
    unusable: [
      {
        file: "kettle.svg",
        icon: "my:kettle",
        reason: "It has a stroke.",
      },
    ],
  };
  home.state.cleanedIcons = {
    "Lamp.svg": CLEANED,
    "label.svg": REFUSED,
    "kettle.svg": { ...CLEANED, name: "kettle" },
  };
  return home;
};

/** Drops files on the drop zone of the tab. */
const drop = async (
  wrapper: Awaited<ReturnType<typeof mountPanel>>["wrapper"],
  files: File[],
) => {
  const zone = wrapper.find("[data-drop]");
  await zone.trigger("drop", { dataTransfer: { files, types: ["Files"] } });
  await flushPromises();
};

beforeEach(() => {
  homeAssistantIcons();
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("the files dropped or picked", () => {
  it("takes SVG files, and says why it skips the others", () => {
    const picked = pickFiles([
      svgFile("lamp.svg"),
      svgFile("LAMP.SVG", 100, ""),
      svgFile("photo.png", 100, "image/png"),
      svgFile("huge.svg", 300 * 1024),
    ]);

    expect(picked.files.map((file) => file.name)).toEqual([
      "lamp.svg",
      "LAMP.SVG",
    ]);
    expect(picked.skipped).toEqual([
      { file: "photo.png", reason: "not_svg", size: 1 },
      { file: "huge.svg", reason: "too_big", size: 300 },
    ]);
    expect(picked.tooMany).toBe(false);
  });

  it("takes no more than one drop holds", () => {
    const many = Array.from({ length: UPLOAD_MOST + 3 }, (_, index) =>
      svgFile(`icon-${index}.svg`),
    );

    const picked = pickFiles(many);

    expect(picked.files).toHaveLength(UPLOAD_MOST);
    expect(picked.tooMany).toBe(true);
  });
});

describe("the name of an icon", () => {
  it("is lower case words with hyphens between them", () => {
    expect(isIconName("lamp")).toBe(true);
    expect(isIconName("floor-lamp-2")).toBe(true);
    expect(isIconName("Lamp")).toBe(false);
    expect(isIconName("lamp-")).toBe(false);
    expect(isIconName("floor--lamp")).toBe(false);
    expect(isIconName("")).toBe(false);
  });

  it("is taken by an icon, or by a file that cannot be used, but not by the file cleaned up", () => {
    const existing = { icons: ["boat"], files: ["Kettle.svg"], aliases: {} };

    expect(nameTaken("boat", existing)).toBe("replaceable");
    expect(nameTaken("kettle", existing)).toBe("replaceable");
    expect(
      nameTaken("kettle", existing, { file: "kettle.svg" }),
    ).toBeUndefined();
    expect(nameTaken("lamp", existing)).toBeUndefined();
  });

  it("is never free as the old name of another icon", () => {
    const existing = {
      icons: ["sail-boat"],
      files: [],
      aliases: { boat: "sail-boat" },
    };

    expect(nameTaken("boat", existing)).toBe("old_name");
  });

  it("draws the original in its own colors, and nothing it does not know", () => {
    expect(partColor("#ff0000")).toBe("#ff0000");
    expect(partColor("red")).toBe("currentColor");
    expect(partColor('#fff" onload="x')).toBe("currentColor");
    expect(partColor(undefined)).toBe("currentColor");
  });

  it("says a failed save by the error Spook gave, or what it refused", () => {
    expect(saveProblemKey("name_taken")).toBe(
      "icons_page.upload.errors.name_taken",
    );
    expect(saveProblemKey("came_out_wrong")).toBe(
      "icons_page.upload.refusals.came_out_wrong",
    );
  });
});

describe("adding your own icons on the tab", () => {
  it("shows what I made of a dropped file, and saves it under its name", async () => {
    const home = withFolder();
    const { wrapper } = await mountPanel(home.hass, "/icons");

    await drop(wrapper, [svgFile("Lamp.svg")]);

    const card = wrapper.find('[data-upload="Lamp.svg"]');
    expect(card.find("[data-original] path").attributes("fill")).toBe(
      "#ff0000",
    );
    expect(card.findAll("[data-cleaned]")).toHaveLength(2);
    expect(card.find("[data-cleaned-path]").attributes("d")).toBe(
      "M4 4H20V20H4Z",
    );
    expect(card.find('[data-note="fitted"]').text()).toContain(
      text("icons_page.upload.notes.fitted", {}),
    );
    expect((card.find("[data-name]").element as HTMLInputElement).value).toBe(
      "lamp",
    );

    await card.find("[data-save]").trigger("click");
    await flushPromises();

    expect(home.state.createdIcons).toEqual([
      {
        content: "<svg/>".padEnd(100, " "),
        file_name: "Lamp.svg",
        name: "lamp",
        fit: true,
        replace: false,
      },
    ]);
    expect(wrapper.find('[data-upload="Lamp.svg"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("says why a file cannot be an icon, and offers no save", async () => {
    const { wrapper } = await mountPanel(withFolder().hass, "/icons");

    await drop(wrapper, [svgFile("label.svg")]);

    const card = wrapper.find('[data-upload="label.svg"]');
    expect(card.find("[data-refused]").text()).toContain(
      text("icons_page.upload.refusals.text", {}),
    );
    expect(card.find("[data-save]").exists()).toBe(false);
    wrapper.unmount();
  });

  it("lists what it skipped", async () => {
    const { wrapper } = await mountPanel(withFolder().hass, "/icons");

    await drop(wrapper, [svgFile("photo.png", 100, "image/png")]);

    expect(wrapper.find('[data-skipped-file="photo.png"]').text()).toBe(
      text("icons_page.upload.not_svg_file", { file: "photo.png" }),
    );
    wrapper.unmount();
  });

  it("asks before it replaces an icon of the same name", async () => {
    const home = withFolder();
    home.state.cleanedIcons["Lamp.svg"] = { ...CLEANED, name: "boat" };
    const { wrapper } = await mountPanel(home.hass, "/icons");

    await drop(wrapper, [svgFile("Lamp.svg")]);

    const card = wrapper.find('[data-upload="Lamp.svg"]');
    expect(card.find("[data-taken]").exists()).toBe(true);
    expect(card.find("[data-save]").attributes("disabled")).toBeDefined();

    await card.find("button[data-replace]").trigger("click");
    await card.find("[data-save]").trigger("click");
    await flushPromises();

    expect(home.state.createdIcons).toMatchObject([
      { name: "boat", replace: true },
    ]);
    wrapper.unmount();
  });

  it("offers no replace for the old name of another icon", async () => {
    const home = withFolder();
    home.state.cleanedIcons["Lamp.svg"] = { ...CLEANED, name: "yacht" };
    const { wrapper } = await mountPanel(home.hass, "/icons");

    await drop(wrapper, [svgFile("Lamp.svg")]);

    const card = wrapper.find('[data-upload="Lamp.svg"]');
    expect(card.find("[data-taken]").text()).toBe(
      text("icons_page.upload.taken_old_name", {
        icon: "my:yacht",
        current: "my:sail-boat",
      }),
    );
    expect(card.find("[data-replace]").exists()).toBe(false);
    expect(card.find("[data-save]").attributes("disabled")).toBeDefined();
    wrapper.unmount();
  });

  it("says what went wrong on a save Spook turned down", async () => {
    const home = withFolder();
    home.state.refuseCreateIcon = { code: "too_many", message: "Too many." };
    const { wrapper } = await mountPanel(home.hass, "/icons");

    await drop(wrapper, [svgFile("Lamp.svg")]);
    await wrapper.find("[data-save]").trigger("click");
    await flushPromises();

    expect(wrapper.find("[data-save-problem]").text()).toBe(
      text("icons_page.upload.save_failed", {
        reason: text("icons_page.upload.errors.too_many"),
      }),
    );
    wrapper.unmount();
  });
});

describe("cleaning up a file Spook cannot use", () => {
  it("opens from the list of those files", async () => {
    const { wrapper, router } = await mountPanel(withFolder().hass, "/icons");

    await wrapper.find('[data-clean-up="kettle.svg"]').trigger("click");
    await flushPromises();

    expect(router.currentRoute.value.query.clean).toBe("kettle.svg");
    expect(wrapper.find("[data-clean-up-intro]").exists()).toBe(true);
    wrapper.unmount();
  });

  it("replaces the file only after a confirmation", async () => {
    const home = withFolder();
    const { wrapper, router } = await mountPanel(
      home.hass,
      "/icons?clean=kettle.svg",
    );

    const card = wrapper.find('[data-upload="kettle.svg"]');
    expect((card.find("[data-name]").element as HTMLInputElement).value).toBe(
      "kettle",
    );
    // Its own file makes way: that is no name taken.
    expect(card.find("[data-taken]").exists()).toBe(false);

    await card.find("[data-save]").trigger("click");
    await flushPromises();
    expect(home.state.createdIcons).toEqual([]);

    const confirm = document.querySelector<HTMLElement>("[data-confirm]");
    confirm!.click();
    await flushPromises();

    expect(home.state.createdIcons).toEqual([
      { file: "kettle.svg", name: "kettle", fit: true, replace: false },
    ]);
    expect(router.currentRoute.value.query.clean).toBeUndefined();
    wrapper.unmount();
  });

  it("says so when the file is gone", async () => {
    const { wrapper } = await mountPanel(
      withFolder().hass,
      "/icons?clean=gone.svg",
    );

    expect(wrapper.find("[data-clean-up-gone]").text()).toBe(
      text("icons_page.upload.clean_up_gone", { file: "gone.svg" }),
    );
    wrapper.unmount();
  });
});
