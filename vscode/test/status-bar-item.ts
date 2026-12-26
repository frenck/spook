// An item in the status bar, which remembers whether it shows. The rest of it
// is what the code under test writes on it.
export function fakeStatusBarItem(id?: string): any {
  return {
    id,
    visible: false,
    show() {
      this.visible = true;
    },
    hide() {
      this.visible = false;
    },
    dispose() {
      this.visible = false;
    },
  };
}
