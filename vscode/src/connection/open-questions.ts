let open = 0;

// Counts a question for as long as it waits for the person. VS Code only knows
// that there is a notification, not that it is one of Spook.
export async function asking<T>(question: PromiseLike<T>) {
  open++;
  try {
    return await question;
  } finally {
    open--;
  }
}

// Something that can wait does so, instead of asking two things at once.
export const isAsking = () => open > 0;
