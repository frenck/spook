import type { LocalIconCleaned } from "@spook/shared/websocket/local-icons-clean";
import { flushPromises } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

const pictureFile = (name: string, size = 100, type = "image/png") =>
  new File([new Uint8Array(size)], name, { type });

const TRACED: LocalIconCleaned = {
  name: "logo",
  taken: false,
  icon: {
    path: "M4 4H20V20H4Z",
    viewBox: "0 0 24 24",
    fitted: true,
    size: 120,
    notes: [
      { code: "traced", placeholders: {} },
      { code: "busy", placeholders: { count: "45" } },
    ],
    original: [],
  },
  trace: { threshold: 42, smoothing: 50, invert: false },
};

const TRACED_NOTHING: LocalIconCleaned = {
  name: "faint",
  taken: false,
  refused: {
    code: "picture_nothing",
    placeholders: {},
    message: "at this threshold, nothing of it is left to trace",
  },
  trace: { threshold: 99, smoothing: 50, invert: false },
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
    "logo.png": TRACED,
    "faint.png": TRACED_NOTHING,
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
  it("takes SVG files and pictures, and says why it skips the others", () => {
    const picked = pickFiles([
      svgFile("lamp.svg"),
      svgFile("LAMP.SVG", 100, ""),
      pictureFile("photo.png"),
      pictureFile("Logo.JPG", 100, ""),
      pictureFile("drawing.pdf", 100, "application/pdf"),
      svgFile("huge.svg", 300 * 1024),
      pictureFile("big.webp", 300 * 1024, "image/webp"),
      pictureFile("huge.gif", 3 * 1024 * 1024, "image/gif"),
    ]);

    expect(picked.files.map(({ file, kind }) => [file.name, kind])).toEqual([
      ["lamp.svg", "svg"],
      ["LAMP.SVG", "svg"],
      ["photo.png", "picture"],
      ["Logo.JPG", "picture"],
      ["big.webp", "picture"],
    ]);
    expect(picked.skipped).toEqual([
      { file: "drawing.pdf", reason: "not_supported", size: 1 },
      { file: "huge.svg", reason: "too_big", size: 300, limit: 256 },
      { file: "huge.gif", reason: "too_big", size: 3072, limit: 2048 },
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

    await drop(wrapper, [
      pictureFile("drawing.pdf", 100, "application/pdf"),
      pictureFile("huge.png", 3 * 1024 * 1024),
    ]);

    expect(wrapper.find('[data-skipped-file="drawing.pdf"]').text()).toBe(
      text("icons_page.upload.not_supported_file", { file: "drawing.pdf" }),
    );
    expect(wrapper.find('[data-skipped-file="huge.png"]').text()).toBe(
      text("icons_page.upload.too_big_file", {
        file: "huge.png",
        size: "3072",
        limit: "2048",
      }),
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

/** Drops a picture, and waits until it is read and its card answered. */
const dropPicture = async (
  wrapper: Awaited<ReturnType<typeof mountPanel>>["wrapper"],
  file: File,
) => {
  await drop(wrapper, [file]);
  await vi.waitFor(() => {
    expect(wrapper.find(`[data-upload="${file.name}"]`).exists()).toBe(true);
  });
  await flushPromises();
};

describe("tracing a picture", () => {
  it("shows the picture next to what I traced, and warns when it looks like a photo", async () => {
    const home = withFolder();
    const { wrapper } = await mountPanel(home.hass, "/icons");

    await dropPicture(wrapper, pictureFile("logo.png"));

    expect(home.state.cleanAsked).toEqual([
      {
        picture: btoa("\0".repeat(100)),
        file_name: "logo.png",
        smoothing: 50,
        invert: false,
      },
    ]);
    const card = wrapper.find('[data-upload="logo.png"]');
    expect(card.find("[data-original-picture]").attributes("src")).toMatch(
      /^data:image\/png;base64,/,
    );
    expect(card.find("[data-original] svg").exists()).toBe(false);
    expect(card.find('[data-note="busy"]').classes()).toContain("text-warning");
    expect(card.find('[data-note="traced"]').classes()).not.toContain(
      "text-warning",
    );
    expect(card.find("[data-trace]").exists()).toBe(true);
    wrapper.unmount();
  });

  it("traces again once a slider rests, and saves with the settings shown", async () => {
    const home = withFolder();
    const { wrapper } = await mountPanel(home.hass, "/icons");
    await dropPicture(wrapper, pictureFile("logo.png"));
    vi.useFakeTimers();
    try {
      const card = wrapper.find('[data-upload="logo.png"]');

      await card.find("button[data-invert]").trigger("click");
      expect(home.state.cleanAsked).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(400);
      await flushPromises();

      expect(home.state.cleanAsked).toHaveLength(2);
      expect(home.state.cleanAsked[1]).toMatchObject({
        threshold: 42,
        smoothing: 50,
        invert: true,
        fit: true,
      });

      await card.find("[data-save]").trigger("click");
      await flushPromises();

      expect(home.state.createdIcons).toEqual([
        expect.objectContaining({
          file_name: "logo.png",
          name: "logo",
          fit: true,
          threshold: 42,
          smoothing: 50,
          invert: true,
          replace: false,
        }),
      ]);
      wrapper.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the sliders when nothing is left to trace", async () => {
    const { wrapper } = await mountPanel(withFolder().hass, "/icons");

    await dropPicture(wrapper, pictureFile("faint.png"));

    const card = wrapper.find('[data-upload="faint.png"]');
    expect(card.find("[data-refused]").text()).toContain(
      text("icons_page.upload.refusals.picture_nothing", {}),
    );
    expect(card.find("[data-trace]").exists()).toBe(true);
    expect(card.find("[data-save]").exists()).toBe(false);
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
