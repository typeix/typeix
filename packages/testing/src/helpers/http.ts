import {createServer, IncomingMessage, request as httpRequest, Server} from "http";
import {AddressInfo} from "net";
import {pipeServer, ServerConfig} from "@typeix/resty";

export interface HttpResult {
  status: number;
  headers: IncomingMessage["headers"];
  body: string;
  json: any;
}

export interface BootedServer {
  server: Server;
  port: number;
  moduleInjector: any;
  close(): Promise<void>;
}

export function listen(server: Server): Promise<number> {
  return new Promise(resolve => server.listen(0, () => resolve((server.address() as AddressInfo).port)));
}

export function closeServer(server: Server): Promise<void> {
  return new Promise(resolve => server.close(() => resolve()));
}

export async function bootServer(Application: Function, config?: ServerConfig): Promise<BootedServer> {
  const server = createServer();
  const moduleInjector = await pipeServer(server, Application, config);
  const port = await listen(server);
  return {
    server,
    port,
    moduleInjector,
    close: async () => {
      await closeServer(server);
    }
  };
}

export function send(
  port: number,
  options: {method?: string; path: string; headers?: Record<string, any>; body?: any}
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const payload = options.body === undefined || Buffer.isBuffer(options.body) || typeof options.body === "string"
      ? options.body
      : JSON.stringify(options.body);
    const headers: Record<string, any> = {...(options.headers ?? {})};
    if (
      payload !== undefined &&
      !Buffer.isBuffer(payload) &&
      typeof payload === "string" &&
      headers["content-type"] === undefined
    ) {
      headers["content-type"] = "application/json";
    }
    if (payload !== undefined && headers["content-length"] === undefined) {
      headers["content-length"] = Buffer.byteLength(payload);
    }
    const request = httpRequest(
      {port, path: options.path, method: options.method ?? "GET", headers, agent: false},
      response => {
        const chunks: Array<Buffer> = [];
        response.on("data", chunk => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json: any = undefined;
          try {
            json = text.length === 0 ? undefined : JSON.parse(text);
          } catch {
            json = undefined;
          }
          resolve({status: response.statusCode as number, headers: response.headers, body: text, json});
        });
      }
    );
    request.on("error", reject);
    if (payload !== undefined) {
      request.write(payload);
    }
    request.end();
  });
}

export function settle(ms = 10): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export async function waitFor(predicate: () => boolean, timeoutMs = 3000, intervalMs = 5): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error("waitFor timed out");
    }
    await settle(intervalMs);
  }
}
