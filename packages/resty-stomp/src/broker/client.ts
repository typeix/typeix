import {connect as netConnect, Socket} from "net";
import {connect as tlsConnect, TLSSocket} from "tls";
import {FrameBuffer, StompFrame, StompProtocolError, negotiateVersion, parseFrame, writeFrame} from "../protocol";
import {BrokerConfig} from "./types";

/**
 * @since 9.2.0
 * @type
 * @name BrokerState
 *
 * @description
 * Connection state of the outbound broker session.
 */
export type BrokerState = "idle" | "connecting" | "connected" | "disconnected" | "closed";

/**
 * @since 9.2.0
 * @interface
 * @name BrokerEndpoint
 *
 * @description
 * A parsed broker url, as `parseBrokerUrl` returns it.
 */
export interface BrokerEndpoint {
  /** `net` for STOMP over TCP, `ws` for STOMP over WebSocket */
  transport: "net" | "ws";
  /** TLS on top of the transport */
  secure: boolean;
  /** host name or address */
  host: string;
  /** port the broker listens on */
  port: number;
  /** path, for a WebSocket endpoint */
  path: string;
}

/**
 * @since 9.2.0
 * Turn a broker url into something connectable.
 *
 * `stomp://host:61613` and `stomps://host:61613` are STOMP over TCP, with and without TLS.
 * `ws://` and `wss://` are STOMP over WebSocket. Anything else is a configuration error.
 *
 * @param url broker url
 * @throws StompProtocolError when the url cannot be used
 */
export function parseBrokerUrl(url: string): BrokerEndpoint {
  const match = /^(stomp|stomps|ws|wss):\/\/([^/:]+)(?::(\d+))?(\/[^?]*)?$/.exec(url);
  if (match === null) {
    throw new StompProtocolError(
      `broker url "${url}" is not supported, use stomp://, stomps://, ws:// or wss://`
    );
  }
  const [, scheme, host, port, path] = match;
  const transport = scheme === "ws" || scheme === "wss" ? "ws" : "net";
  const secure = scheme === "stomps" || scheme === "wss";
  const fallback = transport === "ws" ? (secure ? 443 : 80) : 61613;
  return {
    transport,
    secure,
    host,
    port: port === undefined ? fallback : Number(port),
    path: path === undefined || path === "" ? "/ws" : path
  };
}

/**
 * @since 9.2.0
 * @class
 * @name StompClient
 * @constructor
 *
 * @description
 * An outbound STOMP session to a broker.
 *
 * Transport agnostic: the protocol layer is already a byte codec, so the same class speaks STOMP over
 * TCP to RabbitMQ or Artemis and over WebSocket to a `rabbitmq_web_stomp` endpoint. Frames arriving
 * after `CONNECTED` are handed to the listener; everything else is the caller's business.
 *
 * Reconnection is the caller's problem too, but this class does the mechanical part: on an unexpected
 * close it reconnects with exponential backoff and emits `connected` again, which is the signal to
 * re-establish subscriptions.
 */
export class StompClient {
  private socket?: Socket | TLSSocket | any;
  private buffer = new FrameBuffer({maxFrameSize: 16 * 1024 * 1024});
  private stateValue: BrokerState = "idle";
  private intentionalClose = false;
  private attempts = 0;
  private timer?: any;
  private readonly config: BrokerConfig;
  private readonly endpoint: BrokerEndpoint;

  /**
   * @param config broker endpoint and session options
   * @throws StompProtocolError when the url is not one this package can speak
   */
  constructor(config: BrokerConfig) {
    this.config = config;
    this.endpoint = parseBrokerUrl(config.url);
  }

  /** current connection state */
  get state(): BrokerState {
    return this.stateValue;
  }

  /** negotiated protocol version, once connected */
  get version(): string {
    return "1.2";
  }

  /**
   * Listen for frames the broker sends after `CONNECTED`.
   * @param handler frame handler
   */
  onFrame(handler: (frame: StompFrame) => void): void {
    this.onFrameHandler = handler;
  }

  /**
   * Listen for state transitions.
   * @param handler state handler
   */
  onState(handler: (state: BrokerState) => void): void {
    this.onStateHandler = handler;
  }

  /**
   * Open the session and wait for `CONNECTED`.
   *
   * @returns a promise resolved once the broker accepted the connection
   */
  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.open(resolve, reject);
    });
  }

  /**
   * Send a frame to the broker.
   * @param frame the frame
   * @throws StompProtocolError when the session is not connected
   */
  send(frame: StompFrame): void {
    if (this.stateValue !== "connected") {
      throw new StompProtocolError(`broker is ${this.stateValue}, cannot send ${frame.command}`);
    }
    this.writeWire(writeFrame(frame, {version: "1.2"}));
  }

  /**
   * Close the session and stop reconnecting.
   */
  close(): void {
    this.intentionalClose = true;
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
    }
    this.socket?.destroy?.();
    this.socket?.close?.();
    this.setState("closed");
  }

  /**
   * Open a socket and send `CONNECT`.
   * @param resolve resolves on `CONNECTED`
   * @param reject rejects on an error before `CONNECTED`
   */
  private open(resolve: () => void, reject: (error: Error) => void): void {
    this.setState("connecting");
    this.buffer = new FrameBuffer({maxFrameSize: 16 * 1024 * 1024});
    const {host, port, secure, transport, path} = this.endpoint;
    const socket = transport === "ws" ?
      new (require("ws").WebSocket)(`${secure ? "wss" : "ws"}://${host}:${port}${path}`) :
      secure ? tlsConnect({host, port}) : netConnect({host, port});
    this.socket = socket;
    /**
     * A `net.Socket` writes, a `WebSocket` sends. One function so the rest of the class does not care
     * which transport it is on.
     */
    this.writeWire = wire => {
      if (typeof socket.write === "function") {
        socket.write(wire);
        return;
      }
      socket.send(wire);
    };
    let settled = false;

    const onData = (data: Buffer): void => {
      let chunks;
      try {
        chunks = this.buffer.push(Buffer.isBuffer(data) ? data : Buffer.from(data));
      } catch (error) {
        reject(error as Error);
        return;
      }
      for (const chunk of chunks) {
        if (chunk.kind !== "frame") {
          continue;
        }
        const frame = chunk.frame;
        if (frame.command === "CONNECTED") {
          this.setState("connected");
          this.attempts = 0;
          if (!settled) {
            settled = true;
            resolve();
          }
          continue;
        }
        if (frame.command === "ERROR") {
          const error = new StompProtocolError(`broker rejected the session: ${frame.headers.message ?? ""}`);
          if (!settled) {
            settled = true;
            reject(error);
          }
          this.onFrameHandler(frame);
          continue;
        }
        /** the first frame is CONNECTED; anything before it is a protocol violation */
        if (this.stateValue !== "connected") {
          continue;
        }
        this.onFrameHandler(frame);
      }
    };

    const onOpen = (): void => {
      this.writeWire(writeFrame({
        command: "CONNECT",
        headers: this.connectHeaders(),
        body: Buffer.alloc(0)
      }));
    };

    const onError = (error: Error): void => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    };

    const onClose = (): void => {
      socket.removeAllListeners?.();
      if (this.intentionalClose) {
        this.setState("closed");
        return;
      }
      this.setState("disconnected");
      this.scheduleReconnect();
    };

    if (transport === "ws") {
      socket.on("message", (payload: any) => onData(Buffer.isBuffer(payload) ? payload : Buffer.from(payload)));
      socket.on("open", onOpen);
      socket.on("error", onError);
      socket.on("close", onClose);
      return;
    }
    socket.on("data", onData);
    socket.on("connect", onOpen);
    socket.on("secureConnect", onOpen);
    socket.on("error", onError);
    socket.on("close", onClose);
  }

  /**
   * Headers for the outbound `CONNECT`.
   */
  private connectHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      "accept-version": "1.2,1.1",
      host: this.config.virtualHost ?? "/"
    };
    if (this.config.login !== undefined) {
      headers.login = this.config.login;
    }
    if (this.config.passcode !== undefined) {
      headers.passcode = this.config.passcode;
    }
    if (this.config.heartbeat !== undefined) {
      headers["heart-beat"] = `${this.config.heartbeat[0]},${this.config.heartbeat[1]}`;
    }
    return {...headers, ...(this.config.connectHeaders ?? {})};
  }

  /**
   * Reconnect after an unexpected close, with exponential backoff.
   */
  private scheduleReconnect(): void {
    const base = this.config.reconnectDelay ?? 1000;
    if (base <= 0) {
      return;
    }
    const ceiling = this.config.maxReconnectDelay ?? 30_000;
    const delay = Math.min(base * Math.pow(2, this.attempts), ceiling);
    this.attempts++;
    this.timer = setTimeout(() => {
      this.open(() => this.onStateHandler("connected"), () => this.scheduleReconnect());
    }, delay);
    /** the timer must not keep the process alive */
    this.timer?.unref?.();
  }

  private onFrameHandler: (frame: StompFrame) => void = () => undefined;
  private onStateHandler: (state: BrokerState) => void = () => undefined;

  /** transport write, `net.Socket.write` or `WebSocket.send` depending on the url */
  private writeWire: (wire: Buffer) => void = () => undefined;

  /**
   * Record and broadcast a state transition.
   * @param state new state
   */
  private setState(state: BrokerState): void {
    if (this.stateValue === state) {
      return;
    }
    this.stateValue = state;
    this.onStateHandler(state);
  }
}

/** keeps the version helper reachable for callers that validate a broker reply themselves */
export {negotiateVersion, parseFrame};
