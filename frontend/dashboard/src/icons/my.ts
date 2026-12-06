/**
 * The `my:` icons: the SVG files in `spook/icons/` of the
 * configuration, `boat.svg` as `my:boat`.
 *
 * Only this definition loads on every page. What brings the icons, and
 * follows them as they change, loads the first time one shows or the
 * picker opens: see `my-icons.ts`.
 */
import { defineIconSet } from "../icon-loader";

export default defineIconSet({
  prefix: "my",
  list: () => import("../my-icons").then((icons) => icons.localIconList()),
  chunks: [
    {
      from: "",
      load: () => import("../my-icons").then((icons) => icons.localIconPaths()),
    },
  ],
});
