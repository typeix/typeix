import {status as GrpcStatus} from "@grpc/grpc-js";

/**
 * @since 9.5.0
 * @class
 * @name GrpcError
 * @constructor
 *
 * @description
 * An error a caller should act on.
 *
 * Throwing one sends its `status` and `message` to the client unchanged, whatever `errorMasking`
 * says. Anything else is treated as a bug: the client receives `UNKNOWN` with the message replaced,
 * because an uncaught exception should not hand a caller a stack trace or an internal hostname.
 *
 * `details` are joined into the **status message text** a client reads as `error.details`. They do
 * not become the binary `grpc-status-details-bin` trailer: `grpc-js` only honours `error.details`
 * when it is a string, and a structured trailer would need `metadata` set on the thrown value.
 *
 * @example
 * throw new GrpcError(status.NOT_FOUND, `no file with id ${request.id}`);
 */
export class GrpcError extends Error {
  /**
   * @param status a gRPC status code from `@grpc/grpc-js`
   * @param message the reason, sent to the client
   * @param details optional structured details
   */
  constructor(
    readonly status: number,
    message: string,
    readonly details?: Array<{type: string; value: Buffer}>
  ) {
    super(message);
    this.name = "GrpcError";
  }
}

/**
 * @since 9.5.0
 * @interface
 * @name MaskedStatus
 *
 * @description
 * What to send for a thrown value.
 */
export interface MaskedStatus {
  /** gRPC status code */
  code: number;
  /** message sent to the client */
  message: string;
  /**
   * details joined into the status message text.
   *
   * The `{type, value}` shape is kept for a future binary trailer; today only `value` is used, as
   * UTF-8 text joined with a newline.
   */
  details?: Array<{type: string; value: Buffer}>;
}

/**
 * What an unexpected throw reveals.
 *
 * `"status"` is the default and replaces the message: a caller of an internal service should not
 * learn that the database refused a connection to `10.0.0.4`. `"message"` keeps it, `"full"` keeps it
 * and adds the stack as details.
 */
export type ErrorMasking = "status" | "message" | "full";

/**
 * @since 9.5.0
 * @function
 * @name toStatus
 *
 * @description
 * Map a thrown value to the status a client sees.
 *
 * | Thrown | Result |
 * |---|---|
 * | `GrpcError` | its own status, message and details, unchanged |
 * | anything else, `"status"` | `UNKNOWN` with the message replaced |
 * | anything else, `"message"` | `UNKNOWN` with the message kept |
 * | anything else, `"full"` | `UNKNOWN`, message kept, stack as details |
 *
 * @param error the thrown value
 * @param masking the configured masking mode
 * @returns the status to send
 */
export function toStatus(error: unknown, masking: ErrorMasking = "status"): MaskedStatus {
  if (error instanceof GrpcError) {
    return {code: error.status, message: error.message, details: error.details};
  }
  const message = error instanceof Error ? error.message : String(error);
  if (masking === "status") {
    return {code: GrpcStatus.UNKNOWN, message: "Internal error"};
  }
  if (masking === "full" && error instanceof Error && typeof error.stack === "string") {
    return {
      code: GrpcStatus.UNKNOWN,
      message,
      details: [{type: "text/plain", value: Buffer.from(error.stack, "utf8")}]
    };
  }
  return {code: GrpcStatus.UNKNOWN, message};
}

/**
 * @since 9.5.0
 * @function
 * @name cancellationStatus
 *
 * @description
 * The status to send when a handler stops because the client went away.
 *
 * A cancelled call has no client left to read a reply; reporting `CANCELLED` rather than `UNKNOWN`
 * keeps the log honest about what happened.
 */
export function cancellationStatus(): MaskedStatus {
  return {code: GrpcStatus.CANCELLED, message: "Cancelled by the client"};
}
