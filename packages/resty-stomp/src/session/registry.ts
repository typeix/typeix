import {StompProtocolError} from "../protocol/codec";

/**
 * @since 9.2.0
 * @interface
 * @name CompiledDestination
 *
 * @description
 * A destination pattern turned into something matchable, once, at boot.
 *
 * Compiling at declaration time keeps a request on a plain `RegExp.test`, and it means a malformed
 * pattern fails when the class is defined rather than when a client connects.
 */
export interface CompiledDestination {
  /** the original pattern */
  pattern: string;
  /** matcher for a destination, anchored */
  regex: RegExp;
  /** capture names, in pattern order */
  params: Array<string>;
  /**
   * The pattern verbatim when it contains no wildcard or capture, so an exact destination can be
   * looked up in a map instead of being tested.
   */
  literal?: string;
  /** specificity, used to prefer the more precise of two matching patterns */
  weight: number;
}

/**
 * Escape a literal segment for embedding in a regular expression.
 * @param value literal text
 */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * @since 9.2.0
 * @function
 * @name compileDestination
 *
 * @description
 * Compile a destination pattern.
 *
 * | Pattern | Matches |
 * |---|---|
 * | `/app/chat.send` | exactly that destination |
 * | `/topic/*` | one segment: `/topic/chat`, not `/topic/a/b` |
 * | `/topic/**` | the remainder: `/topic`, `/topic/a`, `/topic/a/b` |
 * | `/app/rooms/<room>` | one segment, captured as `room` |
 * | `/app/<room>/messages/*` | captures and wildcards mixed |
 *
 * A leading `/` is optional. `*` never crosses a `/`, `**` always consumes the rest, and a capture
 * is exposed through `match.params`.
 *
 * @param pattern destination pattern
 * @throws StompProtocolError when the pattern is empty or has an unclosed capture
 */
export function compileDestination(pattern: string): CompiledDestination {
  if (typeof pattern !== "string" || pattern.length === 0) {
    throw new StompProtocolError("destination pattern must be a non-empty string");
  }
  const params: Array<string> = [];
  let source = "";
  let weight = 0;
  let literal = true;
  let index = 0;
  while (index < pattern.length) {
    const char = pattern[index];
    if (char === "*") {
      literal = false;
      if (pattern[index + 1] === "*") {
        /**
         * A tail wildcard also covers the parent path: `/topic/**` must match `/topic` as well as
         * `/topic/a`, so a preceding slash becomes optional rather than required.
         */
        if (source.endsWith("/")) {
          source = `${source.slice(0, -1)}(?:/.*)?`;
        } else {
          source += ".*";
        }
        index += 2;
        /** a tail wildcard is the least specific thing a pattern can end with */
        weight += 1;
        continue;
      }
      source += "[^/]*";
      index += 1;
      weight += 2;
      continue;
    }
    if (char === "<") {
      const close = pattern.indexOf(">", index);
      if (close < 0) {
        throw new StompProtocolError(`unclosed capture in destination pattern "${pattern}"`);
      }
      const name = pattern.slice(index + 1, close);
      if (name.length === 0) {
        throw new StompProtocolError(`empty capture name in destination pattern "${pattern}"`);
      }
      params.push(name);
      source += "([^/]+)";
      literal = false;
      weight += 3;
      index = close + 1;
      continue;
    }
    source += escapeRegExp(char);
    index += 1;
    weight += 4;
  }
  return {
    pattern,
    regex: new RegExp(`^${source}$`),
    params,
    literal: literal ? pattern : undefined,
    weight
  };
}

/**
 * @since 9.2.0
 * @interface
 * @name DestinationMatch
 *
 * @description
 * Result of matching a destination against a compiled pattern.
 */
export interface DestinationMatch {
  /** values captured from `<name>` segments */
  params: Record<string, string>;
}

/**
 * @since 9.2.0
 * @function
 * @name matchDestination
 *
 * @description
 * Test a destination against a compiled pattern.
 *
 * @param compiled compiled pattern
 * @param destination the destination a frame carries
 * @returns the captured parameters, or `null` when it does not match
 */
export function matchDestination(compiled: CompiledDestination, destination: string): DestinationMatch | null {
  const match = compiled.regex.exec(destination);
  if (match === null) {
    return null;
  }
  const params: Record<string, string> = {};
  compiled.params.forEach((name, index) => {
    params[name] = match[index + 1];
  });
  return {params};
}

/**
 * @since 9.2.0
 * @class
 * @name DestinationRegistry
 * @constructor
 *
 * @description
 * The destinations one controller handles.
 *
 * Lookup is exact first: a literal destination always reaches its own handler, whatever the
 * declaration order, so a catch-all cannot shadow it. Anything else is tested against the compiled
 * patterns in declaration order, so the first matching pattern wins.
 */
export class DestinationRegistry {
  private readonly literals: Map<string, number> = new Map();
  private readonly compiled: Array<CompiledDestination> = [];
  private readonly handlers: Map<number, any> = new Map();

  /** every registered pattern, in declaration order */
  get patterns(): Array<CompiledDestination> {
    return [...this.compiled];
  }

  /**
   * Register a pattern and the handler that serves it.
   * @param pattern destination pattern
   * @param handler metadata identifying the method, kept opaque here
   * @returns the compiled pattern
   */
  add(pattern: string, handler: any): CompiledDestination {
    const compiled = compileDestination(pattern);
    const index = this.compiled.push(compiled) - 1;
    this.handlers.set(index, handler);
    if (compiled.literal !== undefined) {
      this.literals.set(compiled.literal, index);
    }
    return compiled;
  }

  /**
   * Resolve a destination to its handler.
   * @param destination destination carried by the frame
   * @returns the handler and captured parameters, or `null`
   */
  resolve(destination: string): {handler: any; params: Record<string, string>} | null {
    const exact = this.literals.get(destination);
    if (exact !== undefined) {
      return {handler: this.handlers.get(exact), params: {}};
    }
    for (let index = 0; index < this.compiled.length; index++) {
      const match = matchDestination(this.compiled[index], destination);
      if (match !== null) {
        return {handler: this.handlers.get(index), params: match.params};
      }
    }
    return null;
  }

}
