import {KafkaDefinition} from "./discovery";

/**
 * @since 9.6.0
 * @function
 * @name expandTopics
 *
 * @description
 * Turn the declared topics into the subscriptions a group needs.
 *
 * `"orders.*"` is a prefix, not a Kafka wildcard: Kafka's own subscription is a list of exact topics,
 * so the pattern is expanded against what the broker reports. A pattern that matches nothing is left
 * out and reported by {@link validateDefinitions}, because subscribing to a typo would silently
 * consume nothing.
 *
 * @param definitions the controllers
 * @param available the topics the broker knows
 * @returns exact topics, deduplicated and sorted
 */
export function expandTopics(definitions: Array<KafkaDefinition>, available: Array<string>): Array<string> {
  const topics = new Set<string>();
  for (const definition of definitions) {
    for (const handler of definition.handlers) {
      if (!handler.topic.endsWith(".*")) {
        topics.add(handler.topic);
        continue;
      }
      for (const topic of matchPrefix(handler.topic, available)) {
        topics.add(topic);
      }
    }
  }
  return [...topics].sort();
}

/**
 * @since 9.6.0
 * @function
 * @name validateDefinitions
 *
 * @description
 * Check every controller before a consumer joins a group.
 *
 * Runs at boot, so a duplicate claim or an unreachable pattern fails the process instead of quietly
 * consuming nothing. The topic patterns are expanded first, because two controllers in one group can
 * only conflict on the **expanded** set.
 *
 * @param definitions controllers from `getKafkaDefinitions`
 * @param available topics the broker reports
 * @throws Error naming the controller, the topic and what is available
 */
export function validateDefinitions(definitions: Array<KafkaDefinition>, available: Array<string>): void {
  for (const definition of definitions) {
    const name = classNameOf(definition);
    if (definition.handlers.length === 0) {
      throw new Error(`@KafkaController ${name} in group "${definition.groupId}" declares no @Topic handler`);
    }
    for (const handler of definition.handlers) {
      if (!handler.topic.endsWith(".*")) {
        continue;
      }
      const prefix = handler.topic.slice(0, -2);
      if (matchPrefix(handler.topic, available).length === 0) {
        throw new Error(
          `@Topic("${handler.topic}") ${String(handler.propertyKey)} on ${name}: no topic starts with "${prefix}"; ` +
          `available: ${available.join(", ") || "none"}`
        );
      }
    }
  }

  /** one owner per group + expanded topic: two controllers cannot consume the same records twice */
  const owners = new Map<string, string>();
  for (const definition of definitions) {
    const name = classNameOf(definition);
    for (const handler of definition.handlers) {
      for (const topic of expandHandlerTopics(handler.topic, available)) {
        const key = `${definition.groupId}\u0000${topic}`;
        const owner = owners.get(key);
        if (owner !== undefined && owner !== name) {
          throw new Error(
            `topic "${topic}" is claimed by ${owner} and ${name} in group "${definition.groupId}"`
          );
        }
        owners.set(key, name);
      }
    }
  }
}

/**
 * @since 9.6.0
 * @function
 * @name validateHandlerShape
 *
 * @description
 * Check that a handler's parameters match its batch mode.
 *
 * A batch handler takes `@KafkaBatch()`, a single-record handler takes `@KafkaBody()`. Getting it
 * wrong reads a batch as one record, which is the kind of mistake that only shows up in production.
 *
 * @param definition the controller
 * @throws Error naming the handler and the fix
 */
export function validateHandlerShape(definition: KafkaDefinition, tokens: Map<string, Array<string>>): void {
  const name = classNameOf(definition);
  for (const handler of definition.handlers) {
    const used = tokens.get(String(handler.propertyKey)) ?? [];
    const hasBatch = used.includes("@typeix:kafka:batch");
    const hasBody = used.includes("@typeix:kafka:body");
    if (handler.batch && hasBody) {
      throw new Error(
        `@KafkaBody() ${String(handler.propertyKey)} on ${name}: the topic is declared {batch: true}, ` +
        "so it takes @KafkaBatch()"
      );
    }
    if (!handler.batch && hasBatch) {
      throw new Error(
        `@KafkaBatch() ${String(handler.propertyKey)} on ${name}: the topic is not declared {batch: true}, ` +
        "so it takes @KafkaBody()"
      );
    }
  }
}

/**
 * Whether a declared topic matches an actual one.
 *
 * The boundary is a **dot**: `"orders.*"` covers `orders.created` and `orders.archived` but not
 * `orders`, and `"order.*"` covers nothing when the topics are `orders.…`. A plain `startsWith` would
 * let a typo silently consume an unrelated family of topics.
 *
 * Exported because the dispatch path has to apply the same rule: a subscription and a handler that
 * disagreed about what a pattern means would drop records that were already fetched.
 *
 * @param pattern an exact topic or a `prefix.*` pattern
 * @param topic an actual topic
 * @since 9.6.0
 */
export function matchesTopic(pattern: string, topic: string): boolean {
  return pattern.endsWith(".*") ? topic.startsWith(`${pattern.slice(0, -2)}.`) : pattern === topic;
}

/**
 * Topics a `prefix.*` pattern covers.
 *
 * @param pattern a `prefix.*` pattern
 * @param available the broker's topics
 */
function matchPrefix(pattern: string, available: Array<string>): Array<string> {
  return available.filter(topic => matchesTopic(pattern, topic));
}

/**
 * The topics one handler claims.
 * @param topic its topic or pattern
 * @param available broker topics
 */
function expandHandlerTopics(topic: string, available: Array<string>): Array<string> {
  if (!topic.endsWith(".*")) {
    return [topic];
  }
  return matchPrefix(topic, available);
}

/**
 * The class name of a definition, for an error message.
 * @param definition the controller
 */
function classNameOf(definition: KafkaDefinition): string {
  return (definition.provider.provide as any)?.name ?? String(definition.provider.provide);
}
