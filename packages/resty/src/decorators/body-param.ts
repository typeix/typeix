import {createParameterDecorator} from "@typeix/metadata";
import {StandardSchema} from "../schema";

/**
 * Prefix of every token a `@Body()` parameter resolves from.
 *
 * A token is built per **parameter**, not per type: two `@Body()` parameters on one method would
 * otherwise share one injector key, and a DTO that is also a registered provider would shadow the
 * payload with a module-level instance.
 */
export const BODY_PARAM = "@typeix:body:";

/**
 * @since 9.6.0
 * @interface
 * @name BodyOptions
 *
 * @description
 * How one `@Body()` parameter is decoded.
 */
export interface BodyOptions {
  /**
   * The type to build.
   *
   * Defaults to the declared parameter type, which is enough for a class. A TypeScript interface
   * erases to `Object` at runtime, so it needs this: `@Body({type: OrderDto})`.
   *
   * A one-element array means a list — `@Body({type: [OrderDto]})` — the same spelling
   * `@ApiBody({type})` uses, so the decoded value and the generated document agree.
   */
  type?: Function | [Function];
  /**
   * Full control over decoding.
   *
   * Receives the bytes and the content type, and wins over `type` — a throw becomes a 400. Use it
   * for a non-JSON format or for a deep mapping.
   */
  transform?: (raw: Buffer, contentType: string) => any;
  /**
   * Reject an empty body with 400.
   *
   * Off by default: `undefined` is a legitimate value for a body-less POST, and the handler decides
   * whether its absence is an error.
   */
  required?: boolean;
  /** Deliver the bytes untouched, with no parse. */
  raw?: boolean;
  /**
   * Accepted content types.
   *
   * Defaults to `application/json` plus any `+json` suffix. Anything else is a 415, so a client
   * sending the wrong type is told so instead of receiving an unexplainable parse error.
   */
  contentType?: Array<string>;
  /**
   * Reject a payload larger than this many bytes with 400.
   *
   * Unset means no limit, which is the pre-existing behaviour of `BodyAsBufferInterceptor`.
   */
  limit?: number;
  /**
   * Validate the decoded value.
   *
   * A throw becomes a 400 carrying the message. Runs after `transform`/parse, so it sees the final
   * value the handler would get.
   */
  validate?: (value: any) => void;
  /**
   * Validate the decoded value with a Standard Schema (Zod, Valibot, ArkType, ...).
   *
   * Runs after `transform`/parse and the schema's parsed output is what the handler receives.
   * Validation may be asynchronous; a failure becomes a 400 carrying the issues.
   */
  schema?: StandardSchema;
}

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name Body
 *
 * @description
 * Deliver the request body to a handler parameter, decoded.
 *
 * The counterpart of what the framework already does for the response: a handler returns an object
 * and the router serialises it, so a handler declares an object and the body is deserialised for it.
 *
 * The parameter is **opt-in and explicit** on purpose. resty resolves an undecorated parameter as an
 * injector token, so `create(body: any)` looks for a provider named `Object` and a DTO that happens to
 * be a registered provider silently receives an empty instance. Inferring a body from the declared type
 * would change the meaning of code that exists today; a decorator cannot.
 *
 * The body is read **after** every global, controller and method interceptor has run, so an
 * authentication layer rejects a request without the payload ever being buffered.
 *
 * @param options how to decode it
 *
 * @example
 * \@POST("/orders")
 * create(\@Body() order: OrderDto): Promise<Order> {
 *   return this.orders.create(order);
 * }
 *
 * @example
 * \@POST("/orders")
 * create(\@Body({type: OrderDto}) order: OrderDto): Promise<Order> {}
 *
 * @example
 * \@POST("/raw")
 * receive(\@Body({raw: true}) bytes: Buffer): Promise<void> {}
 */
export function Body(options: BodyOptions = {}): ParameterDecorator {
  return (target: Object, propertyKey: string | symbol | undefined, parameterIndex: number) => {
    /**
     * The index is only known inside the decorator, so the token is built here and handed to a
     * parameter decorator that records it — the mechanism `@PathParam()` already relies on.
     */
    createParameterDecorator(Body, {
      token: `${BODY_PARAM}${String(propertyKey)}:${parameterIndex}`,
      options
    })(target, propertyKey, parameterIndex);
  };
}

/**
 * @since 9.8.0
 * @decorator
 * @function
 * @name BodySchema
 *
 * @description
 * Deliver the request body validated by a Standard Schema.
 *
 * Equivalent to `@Body({schema})`; the schema's parsed output is delivered and a failure becomes a
 * 400 with the issues. Accepts the same decoding options as `@Body()` besides the schema.
 *
 * @param schema the Standard Schema validating the body
 * @param options extra body options
 */
export function BodySchema(
  schema: StandardSchema,
  options: Omit<BodyOptions, "schema"> = {}
): ParameterDecorator {
  return Body({...options, schema});
}
