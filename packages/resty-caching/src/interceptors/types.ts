/**
 * @since 9.7.0
 * @interface
 * @name CacheOperation
 *
 * @description
 * What the decorator stores for the interceptor.
 *
 * It is captured at decoration time, not at call time, which is where the method identity comes
 * from: the DI `Method` exposes arguments and decorator args but not the property key, so a
 * diagnostic or a default key prefix would have nothing to name without this record.
 */
export interface CacheOperation {
  /** policy name declared in `@CachingConfiguration` */
  policy: string;
  /** `Class#method`, for messages only - it is deliberately not part of the key */
  method: string;
  key?: (args: any[]) => any;
  tags?: ((args: any[]) => string[]) | string[];
  ttl?: number;
  jitter?: number;
  negativeTtl?: number;
  dropOnError?: boolean;
  allEntries?: boolean;
  before?: boolean;
}
