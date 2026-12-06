/**
 * @since 9.2.0
 * @type
 * @name StompVersion
 *
 * @description
 * A STOMP protocol version this package can speak.
 *
 * 1.2 is the default and the only version that is emitted in `CONNECTED`. 1.1 is accepted because
 * it differs only in header escaping and heart-beats, both of which are handled. 1.0 is accepted
 * for completeness: it has no heart-beats and no header escaping, so a 1.0 client is served by
 * simply not escaping.
 */
export type StompVersion = "1.0" | "1.1" | "1.2";

/**
 * @since 9.2.0
 * Commands a client may send.
 */
export type StompClientCommand =
  | "CONNECT"
  | "STOMP"
  | "SEND"
  | "SUBSCRIBE"
  | "UNSUBSCRIBE"
  | "BEGIN"
  | "COMMIT"
  | "ABORT"
  | "ACK"
  | "NACK"
  | "DISCONNECT";

/**
 * @since 9.2.0
 * Commands the server may send.
 */
export type StompServerCommand = "CONNECTED" | "MESSAGE" | "RECEIPT" | "ERROR";

/**
 * @since 9.2.0
 * Any command, in either direction.
 */
export type StompCommand = StompClientCommand | StompServerCommand;

/**
 * Every command a client may send, used by the codec to reject a frame before parsing its headers.
 */
export const CLIENT_COMMANDS: ReadonlySet<string> = new Set<StompClientCommand>([
  "CONNECT",
  "STOMP",
  "SEND",
  "SUBSCRIBE",
  "UNSUBSCRIBE",
  "BEGIN",
  "COMMIT",
  "ABORT",
  "ACK",
  "NACK",
  "DISCONNECT"
]);

/**
 * Every command this package may send.
 */
export const SERVER_COMMANDS: ReadonlySet<string> = new Set<StompServerCommand>([
  "CONNECTED",
  "MESSAGE",
  "RECEIPT",
  "ERROR"
]);

/**
 * Versions this package can speak, highest first because that is the order a client is expected to
 * list them in and the first common one wins.
 */
export const SUPPORTED_VERSIONS: ReadonlyArray<StompVersion> = ["1.2", "1.1", "1.0"];

/**
 * Commands that are part of the protocol but deliberately not implemented.
 *
 * They are answered with an `ERROR` frame rather than being treated as unknown, so a client learns
 * that the server understood the command and chose not to support it.
 */
export const UNSUPPORTED_COMMANDS: ReadonlySet<string> = new Set(["BEGIN", "COMMIT", "ABORT"]);

/**
 * The frame terminator. Every frame ends with exactly one NUL, and a body may contain a NUL only
 * when `content-length` is present.
 */
export const NUL = "\u0000";

/** Line feed. Heart-beats are a single EOL between frames. */
export const LF = "\n";

/** Line feed, carriage return, used by clients that follow the spec strictly. */
export const CRLF = "\r\n";

/**
 * @since 9.2.0
 * @function
 * @name parseVersions
 *
 * @description
 * Read an `accept-version` header.
 *
 * The header is a comma separated list, highest preference first. Whitespace around an item is
 * tolerated because clients differ, and an unknown version is dropped rather than treated as an
 * error - the negotiation only fails when nothing is left.
 *
 * @param header raw `accept-version` value
 * @returns the versions the server could speak, in the client's order
 */
export function parseVersions(header: string | undefined): Array<StompVersion> {
  if (header === undefined || header === "") {
    return [];
  }
  return header
    .split(",")
    .map(item => item.trim())
    .filter(item => SUPPORTED_VERSIONS.some(version => version === item)) as Array<StompVersion>;
}

/**
 * @since 9.2.0
 * @function
 * @name negotiateVersion
 *
 * @description
 * Pick the version to answer a `CONNECT` with.
 *
 * The client lists versions in preference order, so the first one this package speaks wins. A
 * missing header is a 1.0 client, which is what pre-1.1 clients do.
 *
 * @param acceptVersion raw `accept-version` header
 * @returns the negotiated version, or `null` when the client asked for nothing this server speaks
 */
export function negotiateVersion(acceptVersion: string | undefined): StompVersion | null {
  if (acceptVersion === undefined || acceptVersion === "") {
    return "1.0";
  }
  const accepted = parseVersions(acceptVersion);
  return accepted.length === 0 ? null : accepted[0];
}

/**
 * @since 9.2.0
 * @function
 * @name isCommand
 *
 * @description
 * Whether a token is a command, used by the codec to reject a frame before its headers are parsed.
 *
 * @param token first line of a frame
 */
export function isCommand(token: string): token is StompCommand {
  return CLIENT_COMMANDS.has(token) || SERVER_COMMANDS.has(token);
}

/**
 * The larger of two intervals, where `0` means "this side cannot".
 * @param serverValue interval the server can honour
 * @param clientValue interval the client needs
 */
function combine(serverValue: number, clientValue: number): number {
  if (serverValue === 0 || clientValue === 0) {
    return 0;
  }
  return Math.max(serverValue, clientValue);
}

/**
 * @since 9.2.0
 * @function
 * @name negotiateHeartbeat
 *
 * @description
 * Combine what the server offers with what the client asked for.
 *
 * Both sides send `cx,cy`: the interval it can send at, and the interval it wants to receive at. The
 * effective pair follows the protocol rule — the server sends at `max(server.cx, client.cy)` and
 * expects input every `max(client.cx, server.cy)`. `0` on either side means that direction is off.
 *
 * @param server the `[send, receive]` this server offers
 * @param client the raw `heart-beat` header, or undefined when the client did not send one
 * @returns the `[send, receive]` to report in `CONNECTED`
 */
export function negotiateHeartbeat(server: [number, number], client?: string): [number, number] {
  if (client === undefined) {
    /** a client that says nothing cannot do heart-beats */
    return [0, 0];
  }
  const [clientSend, clientReceive] = client.split(",").map(item => Number(item.trim()));
  if (!Number.isFinite(clientSend) || !Number.isFinite(clientReceive)) {
    return [0, 0];
  }
  return [
    combine(server[0], clientReceive),
    combine(server[1], clientSend)
  ];
}
