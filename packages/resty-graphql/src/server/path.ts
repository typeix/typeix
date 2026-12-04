import {isString} from "@typeix/utils";

/**
 * Normalize a mount path: leading slash, no trailing slash
 * @param base
 */
export function normalizePath(base?: string): string {
  const value = isString(base) && base.length > 0 ? base : "/graphql";
  const withLeading = value.charAt(0) === "/" ? value : `/${value}`;
  return withLeading.length > 1 && withLeading.endsWith("/") ? withLeading.slice(0, -1) : withLeading;
}
