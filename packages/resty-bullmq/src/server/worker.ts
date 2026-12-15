import {Injector, verifyProviders} from "@typeix/di";
import {getTelemetry, runInTelemetrySpan} from "@typeix/resty";
import {BullMQConfig} from "../decorators/configuration";
import {BullMQJobContext} from "../decorators/params";
import {BullMQDefinition, BullMQHandler} from "../helpers/discovery";
import {JobScope, jobValueProviders, resolveArguments} from "../helpers/params";
import {
  BullMQError,
  BullMQJob,
  BullMQTransport,
  BullMQWorkerSeam
} from "../transport/types";
import {
  applyInterceptors,
  BullMQInterceptor,
  interceptorContextOf
} from "./interceptors";
import {BullMQHealthSource, BullMQQueueHealth} from "./health";

/**
 * @since 9.8.0
 * @interface
 * @name BullMQLogger
 *
 * @description
 * The log surface a worker uses. `@typeix/logger`'s instance satisfies it.
 */
export interface BullMQLogger {
  debug?(message: any): void;
  warn?(message: any): void;
  error?(message: any): void;
}

/**
 * @since 9.8.0
 * @interface
 * @name BullMQWorkerDependencies
 *
 * @description
 * What a worker needs from the host.
 */
export interface BullMQWorkerDependencies {
  /** the module injector a child injector hangs off */
  moduleInjector: any;
  /** the client seam */
  transport: BullMQTransport;
  /** worker defaults */
  config: Partial<BullMQConfig>;
  /** log sink */
  logger?: BullMQLogger;
  /** application wide interceptors, run before a controller's own */
  interceptors?: Array<BullMQInterceptor>;
}

/** one controller instance and the injector that owns it */
interface Instance {
  definition: BullMQDefinition;
  injector: Injector;
  controller: any;
}

/**
 * @since 9.8.0
 * @class
 * @name BullMQWorker
 * @constructor
 *
 * @description
 * One worker per queue: the instance lifecycle of its controllers and the dispatch of its jobs.
 *
 * The dispatch mirrors an HTTP request: the job is resolved to the controller and handler, a child
 * injector is created per job by default (or per worker / process for the other scopes), the
 * interceptor chain runs, and job tokens are available to both the handler and its providers.
 */
export class BullMQWorker implements BullMQHealthSource {
  /** the worker concurrency */
  readonly concurrency: number;
  private worker?: BullMQWorkerSeam;
  private readonly instances = new Map<BullMQDefinition, Promise<Instance>>();
  private started = false;
  private stopped = false;

  /**
   * @param queue the queue name
   * @param definitions every `@BullMQController` of this queue
   * @param dependencies host services
   */
  constructor(
    readonly queue: string,
    private readonly definitions: Array<BullMQDefinition>,
    private readonly dependencies: BullMQWorkerDependencies
  ) {
    const declared = definitions
      .map(definition => definition.concurrency)
      .filter(value => value !== undefined) as Array<number>;
    this.concurrency = declared.length > 0 ? declared[0] : (dependencies.config.concurrency ?? 1);
  }

  /**
   * Start consuming. Idempotent; a no-op after stop.
   */
  async start(): Promise<void> {
    if (this.started || this.stopped) {
      return;
    }
    this.started = true;
    const seam = await this.dependencies.transport.worker(
      {queue: this.queue, concurrency: this.concurrency},
      job => this.process(job)
    );
    this.worker = seam;
    seam.onError(error => {
      this.dependencies.logger?.error?.(
        `bullmq queue "${this.queue}": worker error: ${messageOf(error)}`
      );
    });
    await seam.waitUntilReady?.();
    this.dependencies.logger?.debug?.(
      `bullmq queue "${this.queue}" started with ${this.handlerNames().join(", ")}, concurrency ${this.concurrency}`
    );
  }

  /**
   * Stop fetching and wait for in-flight jobs, then destroy held instances.
   */
  async stop(): Promise<void> {
    if (this.stopped) {
      return;
    }
    this.stopped = true;
    const worker = this.worker;
    this.worker = undefined;
    if (worker !== undefined) {
      await worker.close();
    }
    for (const pending of this.instances.values()) {
      const instance = await pending;
      instance.injector.destroy();
    }
    this.instances.clear();
  }

  /**
   * The state of this queue worker, for a health snapshot.
   */
  health(): BullMQQueueHealth {
    return {
      queue: this.queue,
      running: this.worker !== undefined && !this.stopped,
      handlers: this.handlerNames(),
      concurrency: this.concurrency
    };
  }

  /**
   * Dispatch one job through resolution, scoping, interceptors and the error hook.
   * @param job the job
   */
  private async process(job: BullMQJob): Promise<unknown> {
    const definition = this.definitionOf(job.name);
    const handler = definition === undefined ? undefined : handlerOf(definition, job.name);
    if (definition === undefined || handler === undefined) {
      throw new BullMQError(
        `no @Job handler for "${job.name}" on queue "${this.queue}"`,
        false
      );
    }
    const context = contextOf(job);
    const scope: JobScope = {job, context};
    const perJob = definition.scope === "job";
    const instance = perJob ? await this.create(definition, scope) : await this.instanceOf(definition);
    try {
      const interceptors = [
        ...(this.dependencies.interceptors ?? []),
        ...definition.interceptors
      ];
      const run = async (): Promise<unknown> => {
        const args = resolveArguments(instance.injector, definition.allMetadata, handler.propertyKey, scope);
        return await Reflect.get(instance.controller, handler.propertyKey).apply(instance.controller, args);
      };
      const execute = async (): Promise<unknown> => {
        if (interceptors.length === 0) {
          return await run();
        }
        return await applyInterceptors(interceptors, interceptorContextOf(job), run);
      };
      return await runInTelemetrySpan(
        getTelemetry(instance.injector) ?? getTelemetry(this.dependencies.moduleInjector),
        `bullmq.process ${this.queue}`,
        {
          kind: "internal",
          attributes: {
            "messaging.system": "bullmq",
            "messaging.destination.name": this.queue,
            "bullmq.job.name": job.name,
            "bullmq.job.id": job.id,
            "bullmq.attempt": job.attempt,
            "typeix.bullmq.controller": definition.prototype?.name
          }
        },
        execute
      );
    } catch (error) {
      if (this.isFinalAttempt(job, error)) {
        await this.notifyFailure(definition, instance, {job, context, failure: error});
      }
      throw error;
    } finally {
      if (perJob) {
        instance.injector.destroy();
      }
    }
  }

  /**
   * Whether this failure ends the job: the last allowed attempt, or an unrecoverable error.
   * @param job the job
   * @param error what was thrown
   */
  private isFinalAttempt(job: BullMQJob, error: unknown): boolean {
    const unrecoverable = (error instanceof BullMQError && error.retryable === false) ||
      (error !== null && typeof error === "object" && (error as any).name === "UnrecoverableError");
    return unrecoverable || job.attempt >= Math.max(1, job.attempts);
  }

  /**
   * Call the controller's `@OnJobError` hook. A throw from the hook is logged, never propagated.
   * @param definition the controller
   * @param instance its instance
   * @param scope the job scope with the failure
   */
  private async notifyFailure(
    definition: BullMQDefinition,
    instance: Instance,
    scope: JobScope
  ): Promise<void> {
    const hook = definition.error;
    if (hook === undefined) {
      return;
    }
    const hookKey = hook.propertyKey as string | symbol;
    try {
      const args = resolveArguments(instance.injector, definition.allMetadata, hookKey, scope);
      await Reflect.get(instance.controller, hookKey).apply(instance.controller, args);
    } catch (hookError) {
      this.dependencies.logger?.error?.(
        `bullmq queue "${this.queue}": @OnJobError on ${nameOf(definition)} threw: ${messageOf(hookError)}`
      );
    }
  }

  /**
   * Build a controller instance in a child injector.
   * @param definition the controller
   * @param scope the job scope, bound on the injector for `scope: "job"`
   */
  private async create(definition: BullMQDefinition, scope?: JobScope): Promise<Instance> {
    const parent = this.parentOf(definition);
    /** job values come first, so a provider of the controller can inject `JOB_DATA` while built */
    const providers = [
      ...(scope === undefined ? [] : jobValueProviders(scope)),
      ...verifyProviders(definition.providers)
    ];
    const injector = await Injector.createAndResolveChild(parent, definition.provider, providers);
    return {definition, injector, controller: injector.get(definition.provider.provide)};
  }

  /**
   * The held instance of a worker or singleton scoped controller.
   * @param definition the controller
   */
  private instanceOf(definition: BullMQDefinition): Promise<Instance> {
    const existing = this.instances.get(definition);
    if (existing !== undefined) {
      return existing;
    }
    const created = this.create(definition).catch(error => {
      this.instances.delete(definition);
      throw error;
    });
    this.instances.set(definition, created);
    return created;
  }

  /**
   * The controller responsible for a job name: exact match first, then `"*"`.
   * @param jobName the job name
   */
  private definitionOf(jobName: string): BullMQDefinition | undefined {
    const exact = this.definitions.find(definition =>
      definition.handlers.some(handler => handler.name === jobName)
    );
    if (exact !== undefined) {
      return exact;
    }
    return this.definitions.find(definition =>
      definition.handlers.some(handler => handler.name === "*")
    );
  }

  /**
   * The injector a controller child hangs off.
   * @param definition the controller
   */
  private parentOf(definition: BullMQDefinition): Injector {
    const moduleInjector = this.dependencies.moduleInjector;
    if (typeof moduleInjector?.getInjector === "function") {
      const parent = moduleInjector.getInjector(definition.module.provide);
      if (parent !== undefined) {
        return parent as Injector;
      }
    }
    return moduleInjector as Injector;
  }

  /**
   * The job names handled by this queue.
   */
  private handlerNames(): Array<string> {
    return [...new Set(this.definitions.flatMap(definition => definition.handlers.map(handler => handler.name)))];
  }
}

/**
 * The `@Job` handler of a controller for a job name.
 * @param definition the controller
 * @param jobName the job name
 */
function handlerOf(definition: BullMQDefinition, jobName: string): BullMQHandler | undefined {
  return definition.handlers.find(handler => handler.name === jobName) ??
    definition.handlers.find(handler => handler.name === "*");
}

/**
 * Build the job context handle.
 * @param job the job
 */
function contextOf(job: BullMQJob): BullMQJobContext {
  return {
    id: job.id,
    name: job.name,
    queue: job.queue,
    attempt: job.attempt,
    attempts: job.attempts,
    timestamp: job.timestamp,
    data: job.data,
    opts: {...job.opts},
    updateProgress: (progress: unknown) => job.updateProgress(progress),
    log: (message: string) => job.log(message)
  };
}

/**
 * The class name of a definition, for logs.
 * @param definition the controller
 */
function nameOf(definition: BullMQDefinition): string {
  return (definition.prototype?.name ?? (definition.provider.provide as any)?.name) ?? "Controller";
}

/**
 * The message of a thrown value.
 * @param error the thrown value
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
