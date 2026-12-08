import { join, Path, strings } from "@angular-devkit/core";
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
  Source,
  template,
  url
} from "@angular-devkit/schematics";
import { Location, NameParser } from "../../utils";
import { mergeSourceRoot } from "../../utils";
import { InterceptorOptions } from "./interceptor.schema";

export function main(options: InterceptorOptions): Rule {
  options = transform(options);
  return chain([mergeSourceRoot(options), mergeWith(generate(options))]);
}

function transform(options: InterceptorOptions): InterceptorOptions {
  const target: InterceptorOptions = Object.assign({}, options);
  if (!target.name) {
    throw new SchematicsException("Option (name) is required.");
  }
  /**
   * `type` defaults to `request`.
   *
   * It used to be mandatory and read from `argv[0]`, which no caller can satisfy: the CLI maps the
   * first positional to `name`, so `typeix generate interceptor auth` always failed validation.
   * `--type=method` still selects the other shape, because the CLI forwards unknown flags.
   */
  target.type = target.type ?? "request";
  if (!["request", "method"].includes(target.type)) {
    throw new SchematicsException("Option (type) must be one of [\"request\", \"method\"].");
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

function generate(options: InterceptorOptions): Source {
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
