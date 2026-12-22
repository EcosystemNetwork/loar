/**
 * Per-route <title> and description for TanStack Router's `head` option.
 * The root route sets the site-wide defaults; the deepest match wins, so a
 * route that returns this replaces them in the tab and in search results.
 */
export function pageHead(title: string, description: string) {
  return {
    meta: [{ title: `${title} · LOAR` }, { name: 'description', content: description }],
  };
}
