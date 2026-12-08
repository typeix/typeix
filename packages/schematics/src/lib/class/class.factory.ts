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
import {ClassOptions} from "./class.schema";

/**
 * Generate a plain class.
 *
 * No module declaration is attempted: a plain class is not a provider, so adding it to `providers`
 * would be wrong. A class that must be injectable is what the `service` or `provider` schematic is
 * for.
 */
export function main(options: ClassOptions): Rule {
  options = transform(options);
  return (tree: Tree, context: SchematicContext) => {
    /** `mergeSourceRoot` rewrites `path` to sit under `src`, so it has to run before generation */
    return chain([mergeSourceRoot(options), mergeWith(generate(options))])(tree, context);
  };
}

function transform(source: ClassOptions): ClassOptions {
  const target: ClassOptions = Object.assign({}, source);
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

function generate(options: ClassOptions) {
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
