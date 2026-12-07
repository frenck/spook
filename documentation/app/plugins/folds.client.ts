/**
 * A link to an anchor inside a fold opens the fold, and lands on the anchor.
 *
 * Folded is `<details>` on this site: `::fold` in the Markdown, and the
 * repair rows of an integration page. Something inside a closed one has no
 * place on the screen, so the browser, and the router, have nothing to
 * scroll to. Every way to arrive is covered:
 *
 * - A page opened with an anchor, from another site or a repair in Home
 *   Assistant.
 * - A link on the page, the table of contents among them. Opened as it is
 *   selected, before the router scrolls, so the router finds it.
 * - The anchor changed by hand in the address bar.
 *
 * It works on the page as it is in the HTML, not on components: a long page
 * wakes up part by part as it scrolls into view, and a fold far down must
 * open before that.
 */

/** The element an anchor like `#run` points at, if it is on this page. */
function targetOf(hash: string): HTMLElement | null {
  if (hash.length < 2) {
    return null;
  }

  try {
    return document.getElementById(decodeURIComponent(hash.slice(1)));
  } catch {
    // A broken escape in a hand-typed address points at nothing.
    return null;
  }
}

/**
 * Open every closed fold around the element, and the folds that open with
 * it when it is a heading. True when one was closed.
 */
function unfold(target: HTMLElement): boolean {
  let opened = openWithHeading(target);

  for (
    let element = target.parentElement;
    element;
    element = element.parentElement
  ) {
    if (element instanceof HTMLDetailsElement && !element.open) {
      element.open = true;
      opened = true;
    }
  }

  return opened;
}

/**
 * A fold marked `opens-with-heading` opens when its heading is the target:
 * somebody who follows a link to an entry came for it. Only the folds of
 * that heading's own part of the page, up to the next heading as big.
 */
function openWithHeading(target: HTMLElement): boolean {
  const level = /^H([2-6])$/.exec(target.tagName)?.[1];
  if (!level) {
    return false;
  }

  let opened = false;

  for (
    let element = target.nextElementSibling;
    element;
    element = element.nextElementSibling
  ) {
    const next = /^H([1-6])$/.exec(element.tagName)?.[1];
    if (next && next <= level) {
      break;
    }

    if (
      element instanceof HTMLDetailsElement &&
      element.dataset.opensWithHeading !== undefined &&
      !element.open
    ) {
      element.open = true;
      opened = true;
    }
  }

  return opened;
}

/**
 * Open what hides the anchor, and land on it. Only scrolls when a fold had
 * to open: otherwise the browser or the router already did, and doing it
 * again would fight a smooth scroll they started.
 */
function land(hash: string) {
  const target = targetOf(hash);
  if (!target || !unfold(target)) {
    return;
  }

  // One frame for the opened fold to get its height.
  requestAnimationFrame(() => target.scrollIntoView({ block: "start" }));
}

export default defineNuxtPlugin((nuxtApp) => {
  // Opened with an anchor. The page is all there after hydration, and once
  // more after a page change in the app, which renders the new page first.
  nuxtApp.hook("app:mounted", () => land(window.location.hash));
  nuxtApp.hook("page:finish", () => land(window.location.hash));

  window.addEventListener("hashchange", () => land(window.location.hash));

  // A link on this page. Captured, so it runs before the router handles the
  // link and scrolls to where it points.
  document.addEventListener(
    "click",
    (event) => {
      const link = (event.target as Element | null)?.closest?.("a[href*='#']");
      if (!(link instanceof HTMLAnchorElement)) {
        return;
      }

      const url = new URL(link.href, window.location.href);
      if (url.pathname === window.location.pathname) {
        land(url.hash);
      }
    },
    { capture: true },
  );
});
