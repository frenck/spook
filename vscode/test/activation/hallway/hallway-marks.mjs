// A hover already on screen can still show the previous subscription result.
// Reopen it while waiting for Home Assistant to evaluate the new draft.
async function checkHover(page, token, expected) {
  const target = page
    .locator(".monaco-editor .view-line:visible span")
    .getByText(token)
    .first();
  const result = page
    .locator(".monaco-hover:visible p")
    .filter({ hasText: expected })
    .first();
  for (let attempt = 0; ; attempt++) {
    await page.mouse.move(0, 0);
    await page.keyboard.press("Escape");
    await target.hover();
    try {
      await result.waitFor({ timeout: 1500 });
      return;
    } catch (error) {
      if (attempt === 5 || error.name !== "TimeoutError") throw error;
    } finally {
      await page.keyboard.press("Escape");
    }
  }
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
