import {join, Path, strings} from "@angular-devkit/core";
import {
  apply,
  chain,
  filter,
  mergeWith,
  move,
  noop,
  Rule,
  SchematicContext,
  SchematicsException,
  template,
  Tree,
  url
} from "@angular-devkit/schematics";
import {Location, NameParser, mergeSourceRoot} from "../../utils";
import {DecoratorOptions} from "./decorator.schema";

/**
 * Generate a decorator.
 *
 * The template uses `createMethodDecorator` from `@typeix/metadata`, the same factory the framework's
 * own decorators are built on, and returns the value it wraps so a decorated method behaves normally.
 */
export function main(options: DecoratorOptions): Rule {
  options = transform(options);
  return (tree: Tree, context: SchematicContext) => {
    /** `mergeSourceRoot` rewrites `path` to sit under `src`, so it has to run before generation */
    return chain([mergeSourceRoot(options), mergeWith(generate(options))])(tree, context);
  };
}

function transform(source: DecoratorOptions): DecoratorOptions {
  const target: DecoratorOptions = Object.assign({}, source);
  if (target.name === undefined || target.name === null || target.name === "") {
    throw new SchematicsException("Option (name) is required.");
  }
  const location: Location = new NameParser().parse(target);
  target.name = strings.dasherize(location.name);
  target.path = strings.dasherize(location.path);
  target.language = target.language !== undefined ? target.language : "ts";
  target.path = target.flat
    ? target.path
    : join(target.path as Path, target.name);
  return target;
}

function generate(options: DecoratorOptions) {
  return (context: SchematicContext) =>
    apply(url(join("./files" as Path, options.language)), [
      options.spec ? noop() : filter(path => !path.endsWith(".spec.ts")),
      template({
        ...strings,
        ...options
      }),
      move(options.path)
    ])(context);
}
