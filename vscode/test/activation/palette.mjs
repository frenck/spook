const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Open a picker with a shortcut, fill in a query and move the focus to a row.
// The list is made when the picker opens. That can be before an extension, the
// active editor or the file search is ready. A view that takes the focus closes
// the picker again. Start over in both cases, with more patience every time.
async function findRow(page, { workbench, shortcut, query, label }, origin) {
  const picker = workbench.locator(".quick-input-widget");
  const row = picker
    .locator(".monaco-list-row:visible")
    .filter({
      has: workbench.locator(".label-name").filter({ hasText: label }),
    })
    .first();

  for (const timeout of [1500, 3000, 6000, 12000, undefined]) {
    try {
      await page.keyboard.press(shortcut);
      await picker.locator("input").first().fill(query, { timeout });
      await row.waitFor({ timeout });

      const focused = row.and(workbench.locator(".focused"));
      for (let step = 0; step < 20 && !(await focused.count()); step++)
        await page.keyboard.press("ArrowDown");
      await focused.waitFor({ timeout });
      return row;
    } catch (error) {
      if (!timeout || error.name !== "TimeoutError") throw error;
      if (await picker.isVisible()) await page.keyboard.press("Escape");
      await origin.restore();
    }
  }
}

// A picker gives the focus back to what had it when it opened. After a view took
// it, that is the view, and the next keys of a test would no longer reach the
// editor. Put it back before opening the picker again.
async function rememberFocus(page) {
  const element = await page.evaluateHandle(() => document.activeElement);
  return {
    restore: () =>
      element.evaluate((node) => node?.isConnected && node.focus()),
  };
}

const commandPicker = (page, title, { workbench = page, label } = {}) => ({
  workbench,
  shortcut: "F1",
  query: ">" + title,
  label: label ?? new RegExp("(^|: )" + escape(title) + "(?:…|\\.{3})?$"),
});

// Open the Command Palette and move its focus to a command, by its title with or
// without the category. Pass the frame as `workbench` when the editor is in one,
// and a `label` when the row does not read the same as the title.
export async function findCommand(page, title, options) {
  const origin = await rememberFocus(page);
  return findRow(page, commandPicker(page, title, options), origin);
}

// Press Enter in the same step as checking the focus. A view can take it at any
// moment, and a separate key press would then go to that view. While results
// come in, the list also removes rows and reuses them for something else. Says
// what was in the way, if anything was.
function acceptRow(row, label) {
  const input = row.closest(".quick-input-widget")?.querySelector("input");
  if (!input) return "the row is gone";
  if (!row.classList.contains("focused")) return "another row is selected";
  const active = row.ownerDocument.activeElement;
  if (active !== input)
    return `the focus is on ${active?.tagName}.${active?.className}`;

  const text = row.querySelector(".label-name")?.textContent ?? "";
  if (!label.test(text.replace(/\s+/g, " ").trim()))
    return "the row is now " + text;

  const ignored = input.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      bubbles: true,
      cancelable: true,
    }),
  );
  return ignored ? "VS Code ignored Enter" : undefined;
}

// Accept a row with the keyboard. Returns when that was.
async function acceptFrom(page, picker) {
  const origin = await rememberFocus(page);
  const refusals = [];
  for (const pause of [100, 500, 1500, 4000, 0]) {
    const row = await findRow(page, picker, origin);
    const started = performance.now();
    const refused = await row
      .evaluate(acceptRow, picker.label, { timeout: 1000 })
      .catch((error) => {
        if (error.name !== "TimeoutError") throw error;
        return "the row did not answer";
      });
    if (refused) {
      refusals.push(refused);
      if (await picker.workbench.locator(".quick-input-widget").isVisible())
        await page.keyboard.press("Escape");
      await origin.restore();
      // Whatever is still opening or closing needs a moment to finish.
      await page.waitForTimeout(pause);
      continue;
    }

    // Never repeat it from here, even when the picker is slow to close.
    await row.waitFor({ state: "hidden" });
    return started;
  }
  throw new Error(
    `Could not choose ${picker.query}: ${refusals.join(", then ")}`,
  );
}

// Run a command from the Command Palette. Returns when it started.
export async function runCommand(page, title, options) {
  return acceptFrom(page, commandPicker(page, title, options));
}

// Open a file of the folder with Quick Open. Pass a `path` to tell it apart from
// a file with the same name, or to open it at a line.
export async function openFile(
  page,
  name,
  { workbench = page, path = name } = {},
) {
  await acceptFrom(page, {
    workbench,
    shortcut: "ControlOrMeta+p",
    query: path,
    label: new RegExp(escape(name)),
  });
}

// Move the cursor to the start or the end of the file. The keys that do that are
// different on a Mac, and Control or Command with Home or End does nothing there.
export async function moveTo(page, place) {
  const mac = process.platform === "darwin";
  const keys = {
    start: mac ? "Meta+ArrowUp" : "Control+Home",
    end: mac ? "Meta+ArrowDown" : "Control+End",
  };
  await page.keyboard.press(keys[place]);
}

// Close the active file. VS Code moves the focus to the next one a moment later,
// and that would close a picker that opens right away.
export async function closeFile(page, file) {
  await page.keyboard.press("ControlOrMeta+w");
  await page
    .locator(".tab")
    .filter({ hasText: file })
    .waitFor({ state: "detached" });
}

// Discard the changes in the active file. An edit that is still settling can
// make it dirty again. Reverting a clean file does nothing, so repeat it.
export async function revertFile(page, file) {
  const clean = page
    .locator(".tab.active:not(.dirty)")
    .filter({ hasText: file })
    .first();
  for (const timeout of [3000, 6000, undefined]) {
    await runCommand(page, "File: Revert File");
    try {
      await clean.waitFor({ timeout });
      return;
    } catch (error) {
      if (!timeout || error.name !== "TimeoutError") throw error;
    }
  }
}
