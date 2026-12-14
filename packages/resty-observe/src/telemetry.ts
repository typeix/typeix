import {
  currentTelemetryContext,
  Telemetry,
  TelemetryContext,
  TelemetrySpan,
  TelemetrySpanOptions,
  TELEMETRY
} from "@typeix/resty";
import {createClassDecorator} from "@typeix/metadata";
import {addBootstrapContributors, IBootstrapContribution} from "@typeix/modules";

/**
 * Structural shape of an OpenTelemetry tracer provider, declared locally so the package compiles
 * without `@opentelemetry/api` installed.
 * @since 9.8.0
 */
export interface ObserveTracerProvider {
  getTracer(name: string, version?: string): any;
}

/**
 * Configuration of `@ObserveConfiguration`.
 * @since 9.8.0
 */
export interface ObserveConfig {
  /** service name used for the tracer when none is named */
  serviceName?: string;
  /** tracer version, passed to `getTracer` */
  version?: string;
  /** explicit tracer name, defaults to `serviceName` then `"typeix"` */
  tracerName?: string;
  /** a pre-built OpenTelemetry tracer; wins over every lookup */
  tracer?: any;
  /** an OpenTelemetry tracer provider, e.g. `NodeTracerProvider` or `BasicTracerProvider` */
  tracerProvider?: ObserveTracerProvider;
  /** an OpenTelemetry API object; when omitted the package requires `@opentelemetry/api` lazily */
  api?: any;
}

/**
 * Metadata key of the observe declaration.
 * @since 9.8.0
 */
export const OBSERVE_CONFIGURATION = "@typeix:observe:configuration";

/**
 * Remove undefined attribute values, which OTel rejects or ignores depending on the exporter.
 * @param attributes the raw attributes
 */
function definedAttributes(attributes?: Record<string, any>): Record<string, any> {
  const result: Record<string, any> = {};
  if (attributes === undefined || attributes === null) {
    return result;
  }
  for (const key of Object.keys(attributes)) {
    if (attributes[key] !== undefined) {
      result[key] = attributes[key];
    }
  }
  return result;
}

/**
 * @since 9.8.0
 * @class
 * @name OpenTelemetryProvider
 *
 * @description
 * Wraps an OpenTelemetry tracer as the typeix {@link Telemetry} contract.
 */
export class OpenTelemetryProvider implements Telemetry {
  constructor(private readonly tracer: any, private readonly api?: any) {
  }

  /**
   * Start a span. Span kinds are mapped onto OTel's numeric enum: internal 0, server 1, client 2.
   *
   * A parent context is passed explicitly as OTel's third argument, so nesting works even when
   * `NodeTracerProvider.register()` was not called and the global context manager is a no-op.
   *
   * @param name span name
   * @param options kind, attributes and optional parent
   */
  startSpan(name: string, options: TelemetrySpanOptions = {}): TelemetrySpan {
    const kind = options.kind === "server" ? 1 : options.kind === "client" ? 2 : 0;
    const spanOptions = {
      kind,
      attributes: definedAttributes(options.attributes)
    };
    const parent = options.parent ?? currentTelemetryContext();
    const span = parent?.value === undefined ?
      this.tracer.startSpan(name, spanOptions) :
      this.tracer.startSpan(name, spanOptions, parent.value);
    let ended = false;
    return {
      setAttribute: (key: string, value: any): void => {
        if (value !== undefined) {
          span.setAttribute?.(key, value);
        }
      },
      recordException: (error: unknown): void => {
        span.recordException?.(error);
      },
      setStatus: (status): void => {
        span.setStatus?.({
          code: status.code === "error" ? 2 : 1,
          message: status.message
        });
      },
      context: (): TelemetryContext => {
        if (this.api?.trace?.setSpan !== undefined && this.api?.context !== undefined) {
          const base = typeof this.api.context.active === "function" ?
            this.api.context.active() :
            this.api.ROOT_CONTEXT;
          return {value: this.api.trace.setSpan(base, span)};
        }
        return {value: span};
      },
      end: (): void => {
        if (!ended) {
          ended = true;
          span.end?.();
        }
      }
    };
  }
}

/**
 * Find the OpenTelemetry API object: the explicit one, or the lazily required
 * `@opentelemetry/api` package when installed.
 *
 * @param config the observe configuration
 * @since 9.8.0
 */
export function resolveObserveApi(config: ObserveConfig = {}): any {
  if (config.api !== undefined && config.api !== null) {
    return config.api;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require("@opentelemetry/api");
  } catch {
    return undefined;
  }
}

/**
 * Find a tracer for a configuration.
 *
 * Order: explicit tracer, explicit tracer provider, the OpenTelemetry API from the configuration,
 * then the lazily required `@opentelemetry/api` package. Returns `undefined` when none exists.
 *
 * @param config the observe configuration
 * @since 9.8.0
 */
export function resolveTracer(config: ObserveConfig = {}): any {
  if (config.tracer !== undefined && config.tracer !== null) {
    return config.tracer;
  }
  const name = config.tracerName ?? config.serviceName ?? "typeix";
  if (config.tracerProvider !== undefined && config.tracerProvider !== null &&
    typeof config.tracerProvider.getTracer === "function") {
    return config.tracerProvider.getTracer(name, config.version);
  }
  const api = resolveObserveApi(config);
  if (api !== undefined && api !== null && api.trace !== undefined && typeof api.trace.getTracer === "function") {
    return api.trace.getTracer(name, config.version);
  }
  return undefined;
}

/**
 * Build the telemetry provider for a configuration, or `undefined` when no tracer resolves.
 * @param config the observe configuration
 * @since 9.8.0
 */
export function createObserveTelemetry(config: ObserveConfig = {}): Telemetry | undefined {
  const api = resolveObserveApi(config);
  const tracer = resolveTracer({...config, api});
  return tracer === undefined ? undefined : new OpenTelemetryProvider(tracer, api);
}

/**
 * @since 9.8.0
 * @decorator
 * @function
 * @name ObserveConfiguration
 *
 * @description
 * Publish the OpenTelemetry telemetry provider on the root module.
 *
 * Contributed in the `after-graph` bootstrap phase, the way `@SecurityConfiguration` and
 * `@CachingConfiguration` install their services. When no tracer can be resolved - the optional
 * `@opentelemetry/api` package is absent and no tracer was supplied - nothing is published and the
 * application runs with telemetry disabled instead of failing to boot.
 *
 * @param config service name, tracer or tracer provider
 *
 * @example
 * import {NodeTracerProvider} from "@opentelemetry/sdk-trace-node";
 * const provider = new NodeTracerProvider();
 * provider.register();
 *
 * \@ObserveConfiguration({serviceName: "orders-api", tracerProvider: provider})
 * \@RootModule({shared_providers: [], controllers: [OrdersController]})
 * class Application {}
 */
export function ObserveConfiguration(config: ObserveConfig = {}): ClassDecorator {
  if (config === null || typeof config !== "object") {
    throw new Error("@ObserveConfiguration: configuration must be an object");
  }
  const snapshot: ObserveConfig = {...config};
  const decorate = createClassDecorator(ObserveConfiguration, snapshot);
  return (target: Function): void => {
    decorate(target);
    addBootstrapContributors(target, {
      after: [(): IBootstrapContribution => {
        const telemetry = createObserveTelemetry(snapshot);
        if (telemetry === undefined) {
          return {};
        }
        return {providers: [{provide: TELEMETRY, useValue: telemetry}]};
      }]
    });
  };
}
