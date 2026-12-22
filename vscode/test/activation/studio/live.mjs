function palette(page) {
  const picker = page.locator(".quick-input-widget");
  const input = picker.locator("input").first();
  const rows = picker.locator(".monaco-list-row:visible");

  async function command(name) {
    // The palette snapshots context keys. Linking and moving the cursor can
    // both change which commands are available after the palette opens.
    const row = rows.filter({ hasText: name }).first();
    for (let attempt = 0; ; attempt++) {
      await page.keyboard.press("F1");
      await input.fill(">Spook: " + name);
      if (
        attempt === 5 ||
        (await row.waitFor({ timeout: 750 }).then(
          () => true,
          () => false,
        ))
      ) {
        await row.click();
        return;
      }
      await page.keyboard.press("Escape");
    }
  }

  return { picker, input, rows, command };
}

export async function linkFolder(page) {
  const { command } = palette(page);
  const offline = page.getByRole("button", {
    name: "Keep Offline",
    exact: true,
  });
  // The offer only has to be out of the way. It can also hide by itself between
  // the check and the click.
  if (await offline.isVisible())
    await offline.click({ timeout: 2000 }).catch((error) => {
      if (error.name !== "TimeoutError") throw error;
    });
  await command("Link Configuration to Home Assistant");
  await page.getByRole("button", { name: "Link Folder", exact: true }).click();
}

export async function checkLive(page) {
  await linkFolder(page);
  const { picker, input, rows, command } = palette(page);
  await page.keyboard.press("ControlOrMeta+p");
  await input.fill("arrival.yaml");
  await rows.filter({ hasText: "arrival.yaml" }).first().click();
  const views = page.locator(".monaco-editor .view-line:visible");
  await views.filter({ hasText: "sensor.test_temperature" }).first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  const render = page
    .locator(".action-widget .monaco-list-row:visible")
    .filter({ hasText: "Render Template" })
    .first();
  // Linking the folder rebuilds the project index before actions are available.
  for (let attempt = 0; ; attempt++) {
    await page.keyboard.press("ControlOrMeta+.");
    try {
      await render.waitFor({ timeout: 1000 });
      break;
    } catch (error) {
      if (attempt === 5 || error.name !== "TimeoutError") throw error;
      await page.keyboard.press("Escape");
    }
  }
  await render.click();
  await views.filter({ hasText: "Dependencies" }).first().waitFor();
  await views
    .filter({ hasText: /Entities.*sensor.test_temperature/ })
    .first()
    .click();
  await page.keyboard.press("ControlOrMeta+w");
  console.log(
    "Rendered a template from its YAML refactor and verified its dependency",
  );
  await views.filter({ hasText: "sensor.test_temperature" }).first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await command("Watch Template");
  const modal = page.locator(".monaco-dialog-box:visible");
  await modal.getByRole("button", { name: "Watch", exact: true }).click();
  const watches = page.locator(".monaco-list-row:visible");
  const watch = watches
    .filter({ hasText: "sensor.test_temperature" })
    .filter({ hasText: "unknown" })
    .first();
  async function watchMenu(row, label) {
    await row.click({ button: "right" });
    await page
      .locator(".monaco-menu:visible")
      .getByText(label, { exact: true })
      .first()
      .hover();
    await page.keyboard.press("Enter");
  }
  await watchMenu(watch, "Save Template Watch…");
  await input.fill("Temperature check");
  await page.keyboard.press("Enter");
  const saved = watches.filter({ hasText: "Temperature check" }).first();
  await watchMenu(saved, "Pause Template Watch");
  await watchMenu(
    saved.filter({ hasText: "Paused" }),
    "Resume Template Watch…",
  );
  await modal.getByRole("button", { name: "Resume", exact: true }).click();
  await watchMenu(saved.filter({ hasText: "unknown" }), "Remove from Watch");
  await saved.waitFor({ state: "hidden" });
  console.log("Saved, paused, resumed and removed a named template watch");

  await page.keyboard.press("ControlOrMeta+p");
  await input.fill("expand_lights.yaml");
  await rows.filter({ hasText: "expand_lights.yaml" }).first().click();
  const lamps = views.filter({ hasText: "lamps:" }).first();
  await lamps.click();
  await page.keyboard.press("End");
  for (const _ of `']) }}"`) await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Control+Space");
  const suggestions = page.locator(".suggest-widget .monaco-list-row:visible");
  await suggestions.filter({ hasText: "light.movie_room" }).first().waitFor();
  await suggestions
    .filter({ hasText: "light.hallway" })
    .waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  console.log("Suggested another light inside an expand list");
  async function pin(id) {
    await views.filter({ hasText: "sequence:" }).first().click();
    await command("Toggle Entity Watch");
    await picker
      .getByText("Toggle watch · Test Home", { exact: true })
      .waitFor();
    await input.fill(id);
    await rows.filter({ hasText: id }).first().click();
  }
  await pin("input_number.hallway_lux");
  const helper = page
    .locator(".sidebar .monaco-list-row:visible")
    .filter({ hasText: "Hallway illuminance" })
    .filter({ hasText: "12" })
    .first();
  await helper.waitFor();
  await pin("input_boolean.hallway_motion");
  // Monaco recycles row elements, so check the list indexes, not DOM order.
  const watchRows = page
    .locator(".sidebar .monaco-list-rows")
    .filter({ hasText: "Hallway illuminance" });
  const motion = watchRows
    .locator(".monaco-list-row:visible")
    .filter({ hasText: "Hallway motion" });
  async function order(first, second) {
    for (const [index, hasText] of [first, second].entries())
      await watchRows
        .locator(`.monaco-list-row[data-index="${index}"]:visible`)
        .filter({ hasText })
        .waitFor();
  }
  await order("Hallway illuminance", "Hallway motion");
  // Check the names exposed to assistive technology and the active row,
  // independent of the visible text and the ordering of recycled DOM nodes.
  const tree = watchRows.locator("xpath=ancestor::*[@role='tree'][1]");
  async function focusedWatch(name) {
    const row = tree.getByRole("treeitem", { name });
    await row.waitFor();
    await page.waitForFunction(
      (item) => {
        const active = document.activeElement;
        return (
          item.id &&
          active?.contains(item) &&
          active.getAttribute("aria-activedescendant") === item.id
        );
      },
      await row.elementHandle(),
    );
  }
  await tree.focus();
  await page.keyboard.press("Home");
  await focusedWatch(
    /Hallway illuminance, input_number\.hallway_lux, 12(?:\.0+)? lx, Watched/,
  );
  await page.keyboard.press("ArrowDown");
  await focusedWatch(
    /Hallway motion, input_boolean\.hallway_motion, (on|off), Watched/,
  );
  console.log("Verified spoken Watch names and keyboard navigation");
  await watchMenu(motion, "Move Watch Up");
  await order("Hallway motion", "Hallway illuminance");
  await watchMenu(motion, "Move Watch Down");
  await order("Hallway illuminance", "Hallway motion");
  await watchMenu(motion, "Remove from Watch");
  await motion.waitFor({ state: "hidden" });
  await watchMenu(helper, "Open Definition");
  await page
    .locator(".tab.active")
    .filter({ hasText: "illuminance.yaml" })
    .waitFor();
  await views.filter({ hasText: "hallway_lux:" }).first().waitFor();
  await watchMenu(helper, "Remove from Watch");
  await helper.waitFor({ state: "hidden" });
  console.log(
    "Opened a live helper from Watch at its linked package definition",
  );
  await page.keyboard.press("ControlOrMeta+p");
  await input.fill("automations.yaml");
  await rows.filter({ hasText: "automations.yaml" }).first().click();

  const lines = page.locator(".monaco-editor .view-line:visible");
  const morning = lines.filter({ hasText: "Morning check" }).first();
  const evening = lines.filter({ hasText: "Evening check" }).first();

  // Both trigger lines must remain on screen. Otherwise scrolling an old
  // decoration out of the viewport could look like clearing it.
  async function listening(expected) {
    await page.waitForFunction((expected) => {
      const lines = [
        ...document.querySelectorAll(".monaco-editor .view-line"),
      ].filter((line) => line.getClientRects().length);
      return ["time_pattern", "sun"].every((kind) => {
        const line = lines.find((line) =>
          new RegExp("trigger:\\s*" + kind + "\\b").test(line.textContent),
        );
        if (!line) return false;
        const marked = [...line.querySelectorAll("span")].some((span) =>
          /Listening|Triggered at/.test(
            getComputedStyle(span, "::after").content,
          ),
        );
        return marked === (kind === expected);
      });
    }, expected);
  }

  await morning.click();
  await listening("time_pattern");
  await evening.click();
  await listening("sun");
  await command("Show Live Checks…");
  await rows
    .filter({ hasText: "File · No live verdict" })
    .filter({ hasText: "Line 15" })
    .filter({ hasText: "Open a recorded run to see its trigger ID" })
    .click();
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: /Ln 15, Col 25 \(24 selected\)/ })
    .first()
    .waitFor();
  console.log(
    "Followed a run-dependent trigger condition from Show Live Checks",
  );
  await morning.click();
  await listening("time_pattern");
  await command("Stop Live Checks in File");
  await listening(null);

  await page.keyboard.press("ControlOrMeta+End");
  // Keep the cursor outside the entity so the hover must use its own ID.
  await lines
    .filter({ hasText: "extra_light" })
    .locator("span")
    .filter({ hasText: "light.hallway" })
    .last()
    .hover();
  const hover = page
    .locator(".monaco-hover:visible")
    .filter({ hasText: "Inspect attributes" })
    .first();
  await hover.getByText("Inspect attributes…", { exact: true }).click();
  await picker
    .getByText("Attributes · light.hallway", { exact: true })
    .first()
    .waitFor();
  await rows.filter({ hasText: "supported_color_modes" }).first().waitFor();
  await page.keyboard.press("Escape");
  console.log("Inspected the hovered light while the cursor was elsewhere");
  await lines.filter({ hasText: "extra_light" }).first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await command("Explain Target");
  await rows
    .filter({ hasText: "light.hallway" })
    .filter({ hasText: "Included by" })
    .first()
    .waitFor();
  await rows.filter({ hasText: "Template · Line 20" }).first().click();
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: /Ln 20, Col \d+ \(19 selected\)/ })
    .first()
    .waitFor();
  console.log(
    "Explained a linked target and selected its unresolved template in the original file",
  );

  // Automations can also lead the ordinary catalog. Check the suggestion
  // heading as well as the first entry before opening its confirmation.
  await morning.click();
  await command("Reload Home Assistant Configuration…");
  await picker.getByText("For this YAML", { exact: true }).first().waitFor();
  await rows
    .first()
    .filter({ hasText: "Automations" })
    .filter({ hasText: "automation.reload" })
    .click();
  const dialog = page
    .locator(".monaco-dialog-box:visible")
    .filter({ hasText: "Reload automations on Test Home?" })
    .filter({
      hasText:
        "Added, changed and removed automations across all YAML files and the automation editor.",
    });
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  console.log("Verified the suggested automation reload and cancelled it");
}
