// What covers the text makes Playwright scroll the editor, and then the line
// can end up below the lines that stick to the top. Scroll back with the wheel,
// which leaves the cursor where it is, from below the text, where nothing has
// a hover.
async function scrollToTop(page, target) {
  const editor = target.locator(
    "xpath=ancestor::div[contains(concat(@class, ' '), 'monaco-editor ')][1]",
  );
  const { x, y, width, height } = await editor.boundingBox();

  await page.mouse.move(x + width / 2, y + height - 40);
  await page.mouse.wheel(0, -5000);
}

// A hover already on screen can still show the previous subscription result.
// Reopen it while waiting for Home Assistant to evaluate the new draft.
export async function readHover(page, target, result) {
  const hover = page.locator(".monaco-hover:visible").first();
  for (let attempt = 0; ; attempt++) {
    await page.mouse.move(0, 0);
    await page.keyboard.press("Escape");
    await hover.waitFor({ state: "hidden" });
    if (attempt) await scrollToTop(page, target);

    try {
      await target.hover({ timeout: 5000 });
      await result.waitFor({ timeout: 1500 });
      return;
    } catch (error) {
      if (attempt === 5 || error.name !== "TimeoutError") throw error;
    } finally {
      await page.keyboard.press("Escape");
    }
  }
}

async function checkHover(page, token, expected) {
  await readHover(
    page,
    page
      .locator(".monaco-editor .view-line:visible span")
      .getByText(token)
      .first(),
    page
      .locator(".monaco-hover:visible p")
      .filter({ hasText: expected })
      .first(),
  );
}

export async function checkCondition(page, passed) {
  await checkHover(
    page,
    "numeric_state",
    passed ? "Condition passes now" : "Condition does not pass now",
  );
}

export async function checkTemplate(page, value) {
  await checkHover(
    page,
    "is_state",
    new RegExp(
      String.raw`(?:Template\s+result|Draft\s+template)\s*·\s*${Number(value)}\s*$`,
    ),
  );
}

// The brief highlight can be disabled by reduced motion. The persistent
// ::after timestamp must change for each subsequent motion event.
const triggered = new WeakMap();

export async function checkTriggered(page) {
  const mark = await page.waitForFunction((previous) => {
    for (const line of document.querySelectorAll(".monaco-editor .view-line")) {
      if (
        !line.getClientRects().length ||
        !/(?:trigger|platform):\s*state\b|input_boolean\.hallway_motion/.test(
          line.textContent,
        )
      )
        continue;
      for (const span of line.querySelectorAll("span")) {
        const label = getComputedStyle(span, "::after").content;
        const timestamp = label.match(/Triggered at\s+(.+?)"$/)?.[1];
        if (timestamp && timestamp !== previous) return timestamp;
      }
    }
  }, triggered.get(page));
  triggered.set(page, await mark.jsonValue());
  await mark.dispose();
}
