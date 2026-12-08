import {Injectable} from "@typeix/di";

/**
 * @since 9.6.0
 * @type
 * @name KafkaScope
 *
 * @description
 * How long a controller instance lives.
 *
 * - `"partition"` — one instance per partition assignment; created on assign, destroyed on revoke.
 *   Kafka's unit of isolation is a partition, not a call, so this is the default.
 * - `"message"` — a fresh instance per record. Perfect isolation, an allocation per message.
 * - `"singleton"` — one instance for the process. Cheapest, and wrong for any handler holding
 *   partition-scoped state, because a rebalance moves partitions between members.
 */
export type KafkaScope = "partition" | "message" | "singleton";

/**
 * @since 9.6.0
 * @interface
 * @name KafkaControllerOptions
 *
 * @description
 * Configuration for one `@KafkaController`.
 */
export interface KafkaControllerOptions {
  /**
   * Consumer group.
   *
   * One consumer per group is created, so two controllers with the same `groupId` share an
   * assignment — which is what a group means.
   */
  groupId: string;
  /** providers resolved in the child injector, next to the message context */
  providers?: Array<any>;
  /** interceptor applied to every record of this controller */
  interceptors?: Array<any>;
  /** instance lifetime, defaults to `"partition"` */
  scope?: KafkaScope;
  /** start reading from the beginning of each partition, defaults to the current end */
  fromBeginning?: boolean;
}

/**
 * Metadata key the controller decorator publishes under.
 */
export const KAFKA_CONTROLLER = "@typeix:kafka:controller";

/**
 * @since 9.6.0
 * @decorator
 * @function
 * @name KafkaController
 *
 * @description
 * Declare a Kafka consumer controller.
 *
 * The class is listed in `@RootModule({controllers})` like any other controller, and `pipeKafka`
 * subscribes its topics in the declared group. A child injector is created per **partition
 * assignment**, so `@Inject()` and `IAfterConstruct` behave as they do elsewhere, and the instance
 * is destroyed on revoke.
 *
 * @param options the group this controller consumes in
 * @returns `ClassDecorator`
 * @throws Error when `groupId` is missing
 *
 * @example
 * \@KafkaController({groupId: "orders-worker"})
 * class OrdersController {
 *   \@Topic("orders.created")
 *   async created(\@KafkaBody() order: OrderCreated): Promise<void> {
 *     await this.orders.handle(order);
 *   }
 * }
 */
export function KafkaController(options: KafkaControllerOptions): ClassDecorator {
  if (options === null || typeof options !== "object" || typeof options.groupId !== "string" || options.groupId === "") {
    throw new Error("@KafkaController: groupId is required, e.g. {groupId: \"orders-worker\"}");
  }
  if (options.scope !== undefined && options.scope !== "partition" && options.scope !== "message" && options.scope !== "singleton") {
    throw new Error(`@KafkaController: scope must be "partition", "message" or "singleton", received "${options.scope}"`);
  }
  return (target: Function): void => {
    Reflect.defineMetadata(KAFKA_CONTROLLER, {
      groupId: options.groupId,
      providers: options.providers ?? [],
      interceptors: options.interceptors ?? [],
      scope: options.scope ?? "partition",
      fromBeginning: options.fromBeginning === true
    }, target);
    /** the injector has to be able to build the class */
    Injectable()(target);
  };
}

/**
 * @since 9.6.0
 * @function
 * @name kafkaControllerOf
 *
 * @description
 * The controller metadata of a class, when it has one.
 *
 * @param target the class
 */
export function kafkaControllerOf(target: Function): KafkaControllerOptions | undefined {
  return Reflect.getMetadata(KAFKA_CONTROLLER, target) as KafkaControllerOptions | undefined;
}
