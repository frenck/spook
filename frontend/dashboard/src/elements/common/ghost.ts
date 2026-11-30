/**
 * Spook himself, for the card that has nothing to report.
 *
 * The drawing and its faces are 40 KB, about 9 KB gzipped: a third of the
 * budget of the bundle everybody loads on every page. So this module is
 * loaded with `import()`, only by a card that shows the ghost, and lands in
 * a chunk of its own.
 *
 * Plain strings on purpose. A chunk that imported Lit would import it from
 * the entry, by a URL without the version in it, and load a second copy of
 * the whole bundle.
 */
import drawing from "../../../../../design/spook/spook.svg?raw";
import faces from "../../../../../design/spook/spook.css?raw";

/**
 * The ghost with one of the faces in `spook.css`, and its stylesheet, as
 * markup for a shadow root. With `light`, an outline for a light background.
 * With `small`, the chunkier face the drawing has for badge sizes.
 */
export const ghostMarkup = (
  mood: string,
  size: number,
  light: boolean,
  small = false,
) =>
  `<style>${faces}</style>` +
  drawing.replace(
    "<svg ",
    `<svg data-mood="${mood}" width="${size}" height="${size}" ` +
      (light ? 'data-theme="light" ' : "") +
      (small ? 'data-size="small" ' : "") +
      'aria-hidden="true" ',
  );
