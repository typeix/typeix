import {Path, strings} from "@angular-devkit/core";
import {
  Rule,
  SchematicContext,
  SchematicsException,
  Tree
} from "@angular-devkit/schematics";
import {AngularAppOptions} from "./angular.schema";

/**
 * Generate an Angular client application.
 *
 * The client is Angular, so this generator delegates to `@schematics/angular:application` rather than
 * re-implementing a framework scaffold. That package is an optional peer — it is not a dependency of
 * `@typeix/schematics`, because a server-only project should not install Angular. When it is missing
 * the generator says so instead of failing with a module stack.
 */
export function main(options: AngularAppOptions): Rule {
  return (tree: Tree, context: SchematicContext) => {
    const angular = loadAngularSchematics();
    if (angular === undefined) {
      throw new SchematicsException(
        "@typeix/schematics: the angular-app generator delegates to @schematics/angular, which is not " +
        "installed. Run `npm i -D @schematics/angular`, or create the client in its own project."
      );
    }
    if (options.name === undefined || options.name === "") {
      throw new SchematicsException("Option (name) is required.");
    }
    const name = strings.dasherize(options.name);
    const root = options.root ?? `apps/${name}`;
    context.logger.info(`Delegating the Angular client to @schematics/angular:application (${root})`);
    return angular({
      ...options,
      name,
      root,
      projectRoot: root as Path,
      directory: root
    })(tree, context);
  };
}

/**
 * Resolve `@schematics/angular` from the project the generator runs in.
 *
 * A `require` inside `try` is the only way to treat it as optional: a static import would make it a
 * hard dependency of this package.
 */
function loadAngularSchematics(): ((options: any) => Rule) | undefined {
  try {
    const factory = require(require.resolve("@schematics/angular/application", {paths: [process.cwd()]}));
    return factory.default ?? factory;
  } catch {
    return undefined;
  }
}
