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
import {Location, NameParser} from "../../utils";
import {LibraryOptions} from "./library.schema";

/** where a workspace records its projects */
const WORKSPACE_CONFIG = "typeix-cli.json";

/**
 * Generate a shared library inside a workspace.
 *
 * A library is a package the applications of the workspace import, so it is written under
 * `libs/<name>` and registered in `typeix-cli.json` under `projects` — the same key the CLI reads to
 * offer a project choice for `typeix generate`. Registering is what makes `typeix build` and the
 * project prompt aware of it; without it the files exist but nothing routes to them.
 */
export function main(options: LibraryOptions): Rule {
  options = transform(options);
  return (tree: Tree, context: SchematicContext) => {
    return chain([
      mergeWith(generate(options)),
      registerProject(options)
    ])(tree, context);
  };
}

function transform(source: LibraryOptions): LibraryOptions {
  const target: LibraryOptions = Object.assign({}, source);
  if (target.name === undefined || target.name === null || target.name === "") {
    throw new SchematicsException("Option (name) is required.");
  }
  const location: Location = new NameParser().parse(target);
  target.name = strings.dasherize(location.name);
  target.path = strings.dasherize(location.path);
  target.language = target.language !== undefined ? target.language : "ts";
  /** the default root is `libs`, matching the entries `sub-app` writes for applications */
  target.root = target.root ?? join("libs" as Path, target.name as Path);
  target.packageName = target.packageName ?? `@${strings.dasherize(target.name)}/core`;
  return target;
}

function generate(options: LibraryOptions) {
  return (context: SchematicContext) =>
    apply(url(join("./files" as Path, options.language)), [
      options.spec ? noop() : filter(path => !path.endsWith(".spec.ts")),
      template({
        ...strings,
        ...options
      }),
      move(options.root as Path)
    ])(context);
}

/**
 * Record the library in the workspace configuration.
 *
 * A tree without `typeix-cli.json` is not a workspace — the generator still writes the files, which is
 * what a test or a standalone package wants.
 */
function registerProject(options: LibraryOptions): Rule {
  return (tree: Tree) => {
    if (!tree.exists(WORKSPACE_CONFIG)) {
      return tree;
    }
    const raw = tree.read(WORKSPACE_CONFIG);
    if (raw === null) {
      return tree;
    }
    const config = JSON.parse(raw.toString());
    config.monorepo = true;
    config.projects = config.projects ?? {};
    config.projects[options.name as string] = {
      type: "library",
      root: options.root,
      sourceRoot: join(options.root as Path, "src" as Path),
      entryFile: "index.ts"
    };
    tree.overwrite(WORKSPACE_CONFIG, JSON.stringify(config, null, 2));
    return tree;
  };
}
