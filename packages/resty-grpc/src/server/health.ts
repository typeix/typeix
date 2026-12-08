import {join} from "path";
import {Server} from "@grpc/grpc-js";
import {loadSync} from "@grpc/proto-loader";
import {DEFAULT_LOADER_OPTIONS} from "../helpers/proto";

/**
 * @since 9.5.0
 * @interface
 * @name HealthHandle
 *
 * @description
 * Control over the served health status.
 */
export interface HealthHandle {
  /**
   * Change the status, which notifies every open `Watch`.
   * @param status `SERVING`, `NOT_SERVING` or `SERVICE_UNKNOWN`
   * @param service the service name, empty for the whole server
   */
  setStatus(status: string, service?: string): void;
}

/**
 * @since 9.5.0
 * @function
 * @name registerHealth
 *
 * @description
 * Serve `grpc.health.v1.Health`, the status Kubernetes and most probes use.
 *
 * The service is implemented here rather than pulled from `grpc-health-check`, because it is one
 * unary rpc and one streaming rpc: a dependency would be a build step for twenty lines. `Check`
 * answers for the whole server and for a named service; `Watch` sends the current status and then
 * follows `setStatus` calls, which is what a client uses to wait for readiness.
 *
 * @param server the grpc-js server
 * @returns a handle to change the status during a drain
 */
export function registerHealth(server: Server): HealthHandle {
  const statuses = new Map<string, string>([["", "SERVING"]]);
  const watchers = new Map<string, Set<(status: string) => void>>();

  const check = (call: any, callback: (error: any, value?: any) => void): void => {
    const service: string = call.request?.service ?? "";
    const status = statuses.get(service);
    if (status === undefined) {
      /** the proto says an unknown service answers NOT_FOUND, not an empty status */
      const error: any = new Error(`unknown service ${service}`);
      error.code = 5;
      callback(error);
      return;
    }
    callback(null, {status});
  };

  const watch = (call: any): void => {
    const service: string = call.request?.service ?? "";
    const current = statuses.get(service) ?? "SERVICE_UNKNOWN";
    call.write({status: current});
    const listeners = watchers.get(service) ?? new Set();
    const listener = (status: string): void => call.write({status});
    listeners.add(listener);
    watchers.set(service, listeners);
    call.on("cancelled", () => listeners.delete(listener));
    call.on("error", () => listeners.delete(listener));
  };

  server.addService(healthDefinition(), {Check: check, Watch: watch});

  return {
    /**
     * Change the status, which notifies every open `Watch`.
     * @param status `SERVING`, `NOT_SERVING` or `SERVICE_UNKNOWN`
     * @param service the service name, empty for the whole server
     */
    setStatus(status: string, service = ""): void {
      statuses.set(service, status);
      for (const listener of watchers.get(service) ?? []) {
        listener(status);
      }
    }
  };
}

/**
 * The `grpc.health.v1.Health` definition, loaded from the proto shipped with this package.
 *
 * It is loaded rather than hand-built because the codecs have to be **protobuf**: a hand-built
 * definition with JSON serializers cannot be called by a real gRPC client, which is the only thing
 * the health service is for. The status enum is resolved to its name, so a client sees `SERVING`.
 */
function healthDefinition(): any {
  const file = join(__dirname, "..", "..", "proto", "health.proto");
  return loadSync(file, {...DEFAULT_LOADER_OPTIONS, enums: String})["grpc.health.v1.Health"];
}
