import {IProvider, verifyProviders} from "@typeix/di";
import {isFunction} from "@typeix/utils";
import {AiTool, AiToolset} from "../decorators/tools";
import {findDecorator, getTargetMetadata} from "../helpers/metadata";
import {AiToolDefinition, AIModuleRecord} from "../interfaces";

/**
 * @since 9.6.0
 * @interface
 * @name AiToolsetDefinition
 *
 * @description
 * One provider class and the `@AiTool` methods it exposes.
 */
export interface AiToolsetDefinition {
  /** provider the class is registered under */
  provider: IProvider;
  /** module that declares it, its injector owns the instance */
  module: Function;
  /** the class */
  toolClass: Function;
  /** name prefix declared by `@AiToolset` */
  prefix: string;
  /** the tools of the class */
  tools: Array<AiToolDefinition>;
}

/**
 * @since 9.6.0
 * @function
 * @name scanToolsets
 *
 * @description
 * Collect the toolsets of a booted application.
 *
 * Toolsets are looked up in `providers` and in `controllers`, the same walk `pipeGraphQL` does for
 * resolvers: a toolset is usually a provider, but one that belongs to a controller is equally
 * legitimate. A class is a toolset when it carries at least one `@AiTool` method, with or without
 * the `@AiToolset` marker - the marker only carries the name prefix.
 *
 * @param moduleInjector the module injector of the application
 * @returns every toolset with its tools
 */
export function scanToolsets(moduleInjector: {getAllMetadata(): Map<any, any>}): Array<AiToolsetDefinition> {
  const result: Array<AiToolsetDefinition> = [];
  for (const [moduleClass, moduleMetadata] of moduleInjector.getAllMetadata()) {
    const record = moduleMetadata as AIModuleRecord;
    const providers = [...(record?.providers ?? []), ...(record?.controllers ?? [])];
    for (const provider of verifyProviders(providers)) {
      const toolClass = provider.useClass ?? provider.provide;
      if (!isFunction(toolClass)) {
        continue;
      }
      const metadata = getTargetMetadata(toolClass);
      const marker = findDecorator(metadata, AiToolset);
      const tools: Array<AiToolDefinition> = [];
      for (const entry of metadata) {
        if (entry.decorator !== AiTool || entry.type !== "method") {
          continue;
        }
        const options = entry.args ?? {};
        const name = options.name ?? `${marker?.args?.prefix ?? ""}${String(entry.propertyKey)}`;
        tools.push({
          name,
          module: moduleClass,
          provider,
          toolClass,
          method: entry.propertyKey as string | symbol,
          description: options.description,
          inputSchema: options.inputSchema,
          needsApproval: options.needsApproval
        });
      }
      if (tools.length > 0) {
        result.push({provider, module: moduleClass, toolClass, prefix: marker?.args?.prefix ?? "", tools});
      }
    }
  }
  return result;
}

/**
 * @since 9.6.0
 * @function
 * @name scanTools
 *
 * @description
 * The flattened tool list of a booted application.
 *
 * @param moduleInjector the module injector of the application
 * @returns every `@AiTool` method of every toolset
 * @throws Error when two toolsets declare the same tool name, which the model could not tell apart
 */
export function scanTools(moduleInjector: {getAllMetadata(): Map<any, any>}): Array<AiToolDefinition> {
  const result: Array<AiToolDefinition> = [];
  const seen = new Set<string>();
  for (const toolset of scanToolsets(moduleInjector)) {
    for (const tool of toolset.tools) {
      if (seen.has(tool.name)) {
        throw new Error(
          `@typeix/resty-ai: the tool name "${tool.name}" is declared by ${tool.toolClass.name} and again elsewhere, ` +
          "tool names must be unique because the model calls them by name"
        );
      }
      seen.add(tool.name);
      result.push(tool);
    }
  }
  return result;
}
