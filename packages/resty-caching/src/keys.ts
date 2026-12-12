import {CachePolicy} from "./interfaces";

/**
 * @since 9.7.0
 * @function
 * @name hashTag
 *
 * @description
 * The Redis Cluster hash tag of a policy.
 *
 * Everything that is addressed together - the value, its tag sets, its reverse index, the policy
 * generation - shares this segment, so `SMEMBERS` + `UNLINK` and a generation `INCR` never cross a
 * slot. Without it Redis answers `CROSSSLOT` for a multi-key command, and only on a cluster,
 * which is exactly the environment where it is hardest to notice in a test.
 */
export function hashTag(policy: string): string {
  return `{${policy}}`;
}

/**
 * @since 9.7.0
 * @interface
 * @name KeyContext
 *
 * @description
 * Everything that makes a key, assembled once per call.
 */
export interface KeyContext {
  namespace: string;
  policy: string;
  prefix?: string;
  version: number;
  method: string;
  separator: string;
  maxLength: number;
}

/**
 * @since 9.7.0
 * @function
 * @name buildKey
 *
 * @description
 * `<namespace>:cache:{<policy>}:<policy>[:<prefix>]:v<version>:<suffix>`
 *
 * One function builds every key in the package. A read and a drop must agree byte for byte - a drop
 * that misses is silent, succeeds, and leaves a stale value behind, which is the worst failure a
 * cache can have - so there is no second implementation to drift.
 *
 * The generation segment is what makes `allEntries` O(1): a bump leaves every old key unreachable
 * instead of enumerating and deleting it.
 */
export function buildKey(context: KeyContext, suffix: string): string {
  const segments: Array<string> = [
    context.namespace,
    "cache",
    hashTag(context.policy),
    context.policy
  ];
  if (context.prefix !== undefined && context.prefix !== "") {
    segments.push(context.prefix);
  }
  segments.push(`v${context.version}`, suffix);
  const key = segments.join(context.separator);
  if (key.length > context.maxLength) {
    throw new Error(
      `Cache key is ${key.length} characters, the limit is ${context.maxLength} - ` +
      "shorten the key function of this policy"
    );
  }
  return key;
}

/**
 * @since 9.7.0
 * @function
 * @name encodeArguments
 *
 * @description
 * The default suffix: the arguments of the call, encoded in order.
 *
 * `JSON.stringify` per argument keeps `"1"` and `1` apart, which a plain join does not - an id of
 * `1` and an id of `"1"` must not share an entry.
 */
export function encodeArguments(args: any[]): string {
  return args
    .map(argument => {
      const encoded = JSON.stringify(argument);
      return encoded === undefined ? "null" : encoded;
    })
    .join("|");
}

/**
 * @since 9.7.0
 * @function
 * @name encodeIdentity
 *
 * @description
 * Turn what a key function returned into a suffix, and refuse the shapes that make a cache wrong.
 *
 * `undefined` and `null` are a skip, not a key: `undefined` would become the literal string
 * `"undefined"`, so every call with a missing id would share one entry.
 */
export function encodeIdentity(value: string | number): string {
  if (typeof value === "string") {
    return value.length === 0 ? "''" : value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`Cache key function returned ${value}, only a finite number is usable`);
    }
    return String(value);
  }
  throw new Error(
    `Cache key function returned ${typeof value}, a string or a number is expected`
  );
}

/**
 * @since 9.7.0
 * @function
 * @name resolveNamespace
 *
 * @description
 * Read the namespace, calling it when it is a function.
 *
 * Called once per boot, which is the point: a namespace of `() => process.env.APP_VERSION`
 * invalidates the whole cache on a deploy without a single delete.
 */
export function resolveNamespace(namespace: string | (() => string) | undefined): string {
  const value = typeof namespace === "function" ? namespace() : namespace;
  if (value === undefined || value === "") {
    return "app";
  }
  if (value.includes(":") || value.includes("{")) {
    throw new Error(`Cache namespace "${value}" cannot contain ":" or "{"`);
  }
  return value;
}

/**
 * @since 9.7.0
 * @function
 * @name ttlOf
 *
 * @description
 * The ttl in milliseconds of one write, with jitter applied.
 *
 * Jitter matters when many keys are written together - a warm-up, an import, a burst of first
 * requests - because they would otherwise expire in the same millisecond and stampede the source
 * of truth at once.
 *
 * @param policy the effective policy
 * @param override seconds given on the decorator
 * @param jitter fraction given on the decorator, `0.2` for ±20%
 * @param random injectable for the suite
 */
export function ttlOf(
  policy: CachePolicy,
  override: number | undefined,
  jitter: number | undefined,
  random: () => number = Math.random
): number {
  const seconds = override ?? policy.ttl ?? 60;
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(`Cache ttl must be a positive number of seconds, got ${seconds}`);
  }
  const spread = jitter ?? policy.jitter ?? 0;
  if (spread < 0 || spread >= 1) {
    throw new Error(`Cache jitter must be within [0, 1), got ${spread}`);
  }
  const factor = spread === 0 ? 1 : 1 + (random() * 2 - 1) * spread;
  return Math.max(1, Math.round(seconds * 1000 * factor));
}
