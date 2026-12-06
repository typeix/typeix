import {createServer as createHttpServer} from "http";
import {createServer as createTcpServer, Socket} from "net";
import {AddressInfo} from "net";
import {WebSocketServer} from "ws";
import {FrameBuffer, StompFrame, parseFrame, writeFrame} from "../protocol";

/**
 * @since 9.2.0
 * A deliberately small STOMP broker, enough to test the relay without Docker.
 *
 * It answers `CONNECT`, records subscriptions, delivers a `SEND` to every subscription whose
 * destination matches, answers `receipt`, and understands `ACK`/`NACK` well enough to report them.
 * It is not a broker and does not pretend to be one — the real-RabbitMQ suite covers actual broker
 * behaviour, this one keeps CI hermetic.
 */
export class FakeBroker {
  readonly received: Array<StompFrame> = [];
  readonly acks: Array<StompFrame> = [];
  readonly nacks: Array<StompFrame> = [];
  private readonly server: any;
  private readonly sockets: Set<Socket> = new Set();
  private readonly subscriptions: Map<string, {socket: Socket; destination: string; id: string}> = new Map();
  private counter = 0;
  private port = 0;

  private wsServer?: WebSocketServer;

  /**
   * @param options `refuseConnect` answers `ERROR` to `CONNECT`, `transport` picks TCP or WebSocket
   */
  constructor(private readonly options: {refuseConnect?: boolean; transport?: "net" | "ws"} = {}) {
    /** `ws` needs an http server for the upgrade, plain STOMP is happy with tcp */
    this.server = this.options.transport === "ws" ?
      createHttpServer() :
      createTcpServer(socket => this.onConnection(socket));
  }

  /** subscriptions the broker currently knows about */
  get subscriptionIds(): Array<string> {
    return [...this.subscriptions.keys()];
  }

  /** start listening and return the port */
  async start(): Promise<number> {
    await new Promise<void>(resolve => this.server.listen(0, () => resolve()));
    this.port = (this.server.address() as AddressInfo).port;
    if (this.options.transport === "ws") {
      /** the same protocol over WebSocket, so the relay's ws transport is exercised too */
      this.wsServer = new WebSocketServer({server: this.server, path: "/ws"});
      this.wsServer.on("connection", (socket: any) => {
        const buffer = new FrameBuffer();
        socket.on("message", (data: Buffer) => {
          for (const chunk of buffer.push(Buffer.isBuffer(data) ? data : Buffer.from(data))) {
            if (chunk.kind === "frame") {
              this.onFrame(socket as unknown as Socket, chunk.frame);
            }
          }
        });
        socket.on("close", () => this.forget(socket as unknown as Socket));
      });
    }
    return this.port;
  }

  /** stop listening */
  async stop(): Promise<void> {
    for (const socket of this.sockets) {
      socket.destroy();
    }
    /** terminate before closing, or `server.close` waits for the websocket clients forever */
    this.wsServer?.clients.forEach(client => client.terminate());
    this.wsServer?.close();
    await new Promise<void>(resolve => this.server.close(() => resolve()));
  }

  /**
   * Deliver a message as if it came from the broker.
   *
   * @param destination destination to deliver to
   * @param body message body
   * @param headers extra headers
   * @param subscriptionId deliver under this id instead of matching subscriptions, so a relay can be
   * tested against a delivery it does not know
   */
  deliver(destination: string, body: string, headers: Record<string, string> = {}, subscriptionId?: string): void {
    if (subscriptionId !== undefined) {
      const target = [...this.sockets][0];
      if (target !== undefined) {
        this.writeTo(target, {
          command: "MESSAGE",
          headers: {destination, subscription: subscriptionId, "message-id": `orphan-${++this.counter}`, ...headers},
          body: Buffer.from(body, "utf8")
        });
      }
      return;
    }
    for (const subscription of this.subscriptions.values()) {
      if (subscription.destination !== destination) {
        continue;
      }
      const id = `broker-${++this.counter}`;
      this.writeTo(subscription.socket, {
        command: "MESSAGE",
        headers: {
          destination,
          subscription: subscription.id,
          "message-id": id,
          ack: id,
          ...headers
        },
        body: Buffer.from(body, "utf8")
      });
    }
  }

  /** drop every client connection, as a broker restart would */
  disconnect(): void {
    for (const socket of this.sockets) {
      socket.destroy();
    }
  }

  /**
   * Attach the frame reader to one accepted connection
   * @param socket the connection
   */
  private onConnection(socket: Socket): void {
    this.sockets.add(socket);
    const buffer = new FrameBuffer();
    socket.on("data", (data: Buffer) => {
      for (const chunk of buffer.push(data)) {
        if (chunk.kind === "frame") {
          this.onFrame(socket, chunk.frame);
        }
      }
    });
    socket.on("close", () => this.forget(socket));
    socket.on("error", () => this.forget(socket));
  }

  /**
   * Answer one client frame
   * @param socket connection it arrived on
   * @param frame the frame
   */
  private onFrame(socket: Socket, frame: StompFrame): void {
    this.received.push(frame);
    switch (frame.command) {
      case "CONNECT":
      case "STOMP":
        if (this.options.refuseConnect === true) {
          this.writeTo(socket, {
            command: "ERROR",
            headers: {message: "access refused"},
            body: Buffer.from("access refused")
          });
          return;
        }
        this.writeTo(socket, {
          command: "CONNECTED",
          headers: {version: "1.2", server: "fake-broker", "heart-beat": "0,0"},
          body: Buffer.alloc(0)
        });
        return;
      case "SUBSCRIBE":
        this.subscriptions.set(frame.headers.id, {
          socket,
          destination: frame.headers.destination,
          id: frame.headers.id
        });
        this.receiptIfAsked(socket, frame);
        return;
      case "UNSUBSCRIBE":
        this.subscriptions.delete(frame.headers.id);
        this.receiptIfAsked(socket, frame);
        return;
      case "SEND":
        this.receiptIfAsked(socket, frame);
        this.deliver(frame.headers.destination, frame.body.toString("utf8"), {
          ...(frame.headers["x-origin"] === undefined ? {} : {"x-origin": frame.headers["x-origin"]})
        });
        return;
      case "ACK":
        this.acks.push(frame);
        return;
      case "NACK":
        this.nacks.push(frame);
        return;
      default:
        return;
    }
  }

  /**
   * Drop the connection and every subscription it owned, as a broker restart would.
   * @param socket the closed socket
   */
  private forget(socket: Socket): void {
    this.sockets.delete(socket);
    for (const [id, subscription] of [...this.subscriptions.entries()]) {
      if (subscription.socket === socket) {
        this.subscriptions.delete(id);
      }
    }
  }

  /**
   * Write a frame to either transport.
   * @param socket tcp or websocket connection
   * @param frame frame to write
   */
  private writeTo(socket: any, frame: StompFrame): void {
    const wire = writeFrame(frame);
    if (typeof socket.write === "function") {
      socket.write(wire);
      return;
    }
    socket.send(wire);
  }

  /**
   * Answer a `receipt` when the frame carried one
   * @param socket connection to answer on
   * @param frame the frame that may have asked
   */
  private receiptIfAsked(socket: Socket, frame: StompFrame): void {
    const receipt = frame.headers.receipt;
    if (receipt === undefined) {
      return;
    }
    this.writeTo(socket, {command: "RECEIPT", headers: {"receipt-id": receipt}, body: Buffer.alloc(0)});
  }
}

/** re-exported so a spec can parse what the relay wrote without another import */
export {parseFrame};
