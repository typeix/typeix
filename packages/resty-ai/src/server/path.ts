import {isTruthy} from "@typeix/utils";

/**
 * @since 9.6.0
 * @function
 * @name normalizePath
 *
 * @description
 * A mount path as the router wants it: rooted, without a trailing slash.
 *
 * @param path the declared path
 * @param fallback used when nothing was declared
 */
export function normalizePath(path: string | undefined, fallback = "/"): string {
  if (path === undefined || path.trim() === "") {
    return fallback;
  }
  let value = path.trim();
  if (!value.startsWith("/")) {
    value = `/${value}`;
  }
  if (value.length > 1 && value.endsWith("/")) {
    value = value.slice(0, -1);
  }
  return value;
}

/**
 * @since 9.6.0
 * @function
 * @name getAIRoutePath
 *
 * @description
 * The full path of an AI route: module path, controller path, method path.
 *
 * The same composition resty uses for an ordinary route, so an `@AIController` mounted under a
 * `@RootModule({path})` lands where the application expects it.
 *
 * @param modulePath path of the module
 * @param controllerPath path of the controller
 * @param methodPath path declared on the method, defaults to the method name
 */
export function getAIRoutePath(modulePath?: string, controllerPath?: string, methodPath?: string): string {
  const parts: Array<any> = [];
  for (const value of [modulePath, controllerPath, methodPath]) {
    if (typeof value === "string") {
      parts.push(...value.split("/"));
    }
  }
  return `/${parts.filter(isTruthy).join("/")}`;
}
