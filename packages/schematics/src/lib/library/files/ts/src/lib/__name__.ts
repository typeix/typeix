/**
 * <%= classify(name) %>
 *
 * The library entry point. Everything exported here is what a workspace application imports from
 * `<%= packageName %>`; keep it the only public surface.
 */
export function <%= camelize(name) %>(): string {
  return "<%= name %>";
}
