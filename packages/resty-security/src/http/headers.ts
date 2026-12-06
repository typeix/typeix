/**
 * @since 9.2.0
 * @function
 * @name appendVary
 *
 * @description
 * Add a value to the `Vary` response header, keeping what is already there.
 *
 * `Vary` is a list, not a value: `setHeader("vary", "Origin")` would drop whatever a compression or
 * proxy layer put there, and a cache keys on the whole list. An entry already present is not
 * repeated, compared case insensitively as the header specification requires.
 *
 * @param response a node `ServerResponse`, or anything with `getHeader` / `setHeader`
 * @param value one or more comma separated values
 */
export function appendVary(
  response: {getHeader(name: string): any; setHeader(name: string, headerValue: any): void},
  value: string
): void {
  const existing = response.getHeader("vary");
  const current = Array.isArray(existing) ?
    existing.map(String) :
    existing === undefined ? [] : [String(existing)];
  const merged = [...current];
  for (const item of value.split(",").map(entry => entry.trim()).filter(entry => entry.length > 0)) {
    if (!merged.some(entry => entry.toLowerCase() === item.toLowerCase())) {
      merged.push(item);
    }
  }
  response.setHeader("vary", merged.join(", "));
}
