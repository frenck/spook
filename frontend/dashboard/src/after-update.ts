/**
 * Spook along with an element of Home Assistant's own, which offers no hook
 * for it: wait for the element, and wrap its `update` (Lit's, public) once.
 */

interface UpdatingElement extends HTMLElement {
  update(changedProperties: unknown): void;
}

/**
 * Calls back after every update of every element with this tag. It has to be
 * cheap, and catch its own errors: the page is not ours.
 */
export function afterUpdate<Updated extends HTMLElement>(
  tag: string,
  callback: (element: Updated) => void,
): void {
  // Older browsers resolve `whenDefined` without the class: it is asked for
  // once it is there.
  customElements.whenDefined(tag).then(() => {
    const prototype: UpdatingElement & { spook?: boolean } =
      customElements.get(tag)!.prototype;
    const update = prototype.update;

    // A second copy of the bundle on the page finds the wrap of the first.
    // Not checked: whether `update` is there. Only Lit calls it, so on an
    // element that is no Lit element the wrap is never called either.
    if (prototype.spook) {
      return;
    }
    prototype.spook = true;

    prototype.update = function (changedProperties) {
      update.call(this, changedProperties);
      callback(this as unknown as Updated);
    };
  });
}
