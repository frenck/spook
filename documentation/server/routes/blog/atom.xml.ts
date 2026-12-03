/** The blog as Atom, see `blogFeed`. */
export default defineEventHandler(async (event) => {
  const feed = await blogFeed(event, { withAuthors: true });

  setResponseHeader(
    event,
    "Content-Type",
    "application/atom+xml; charset=utf-8",
  );
  return feed.atom1();
});
