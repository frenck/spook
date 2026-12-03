/** The blog as RSS 2.0, see `blogFeed`. */
export default defineEventHandler(async (event) => {
  const feed = await blogFeed(event, { withAuthors: false });

  setResponseHeader(
    event,
    "Content-Type",
    "application/rss+xml; charset=utf-8",
  );
  return feed.rss2();
});
