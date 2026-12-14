import {BullMQDefinition} from "./discovery";

/**
 * The class name of a definition, for error messages.
 * @param definition the definition
 */
function classNameOf(definition: BullMQDefinition): string {
  return (definition.prototype?.name ?? (definition.provider.provide as any)?.name) ?? "Controller";
}

/**
 * @since 9.8.0
 * @function
 * @name validateDefinitions
 *
 * @description
 * Check every controller before a worker starts.
 *
 * Runs at boot, so a missing `@Job` handler, a job name claimed twice on the same queue, or two
 * controllers declaring different concurrency for one queue fails the process instead of showing up
 * later as jobs that never run or run with the wrong concurrency.
 *
 * @param definitions controllers from `getBullMQDefinitions`
 * @throws Error naming the controller, the queue and the job
 */
export function validateDefinitions(definitions: Array<BullMQDefinition>): void {
  for (const definition of definitions) {
    const name = classNameOf(definition);
    if (definition.handlers.length === 0) {
      throw new Error(
        `@BullMQController ${name} on queue "${definition.queue}" declares no @Job handler`
      );
    }
  }

  /** one owner per queue + job name: two handlers cannot process the same job twice */
  const owners = new Map<string, string>();
  for (const definition of definitions) {
    const name = classNameOf(definition);
    for (const handler of definition.handlers) {
      const key = `${definition.queue}\u0000${handler.name}`;
      const owner = owners.get(key);
      if (owner !== undefined) {
        throw new Error(
          `job "${handler.name}" on queue "${definition.queue}" is claimed by ${owner} and ${name}`
        );
      }
      owners.set(key, name);
    }
  }

  /** one worker per queue, so every controller of that queue must agree on its concurrency */
  const concurrency = new Map<string, {value: number; owner: string}>();
  for (const definition of definitions) {
    if (definition.concurrency === undefined) {
      continue;
    }
    const name = classNameOf(definition);
    const existing = concurrency.get(definition.queue);
    if (existing !== undefined && existing.value !== definition.concurrency) {
      throw new Error(
        `queue "${definition.queue}" has conflicting concurrency: ${existing.owner} declares ` +
        `${existing.value}, ${name} declares ${definition.concurrency}`
      );
    }
    concurrency.set(definition.queue, {value: definition.concurrency, owner: name});
  }
}

/**
 * @since 9.8.0
 * @function
 * @name matchesJobName
 *
 * @description
 * Whether a handler name matches a job name. `"*"` matches every name.
 *
 * @param pattern the declared handler name
 * @param jobName the job name
 */
export function matchesJobName(pattern: string, jobName: string): boolean {
  return pattern === "*" || pattern === jobName;
}
