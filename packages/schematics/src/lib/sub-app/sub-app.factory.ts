import {join, Path, strings} from "@angular-devkit/core";
import {
  apply,
  chain,
  mergeWith,
  move,
  Rule,
  SchematicContext,
  SchematicsException,
  template,
  Tree,
  url
} from "@angular-devkit/schematics";
import {DEFAULT_AUTHOR, DEFAULT_DESCRIPTION, DEFAULT_LANGUAGE, DEFAULT_VERSION} from "../defaults";
import {Location, NameParser} from "../../utils";
import {SubAppOptions} from "./sub-app.schema";

/** where a workspace records its projects */
const WORKSPACE_CONFIG = "typeix-cli.json";

/**
 * Generate an application inside an existing workspace.
 *
 * The files are the `application` schematic's own templates, written under `apps/<name>` instead of the
 * workspace root, so a sub-application starts as a complete runnable app. Registering it in
 * `typeix-cli.json` under `projects` is what lets `typeix build`, `typeix start` and the
 * `typeix generate` project prompt address it.
 */
export function main(options: SubAppOptions): Rule {
  options = transform(options);
  return (tree: Tree, context: SchematicContext) => {
    return chain([
      mergeWith(generate(options)),
      registerProject(options)
    ])(tree, context);
  };
}

function transform(source: SubAppOptions): SubAppOptions {
  const target: SubAppOptions = Object.assign({}, source);
  if (target.name === undefined || target.name === null || target.name === "") {
    throw new SchematicsException("Option (name) is required.");
  }
  const location: Location = new NameParser().parse(target);
  target.name = strings.dasherize(location.name);
  target.path = strings.dasherize(location.path);
  target.language = target.language !== undefined ? target.language : DEFAULT_LANGUAGE;
  target.author = target.author ?? DEFAULT_AUTHOR;
  target.description = target.description ?? DEFAULT_DESCRIPTION;
  target.version = target.version ?? DEFAULT_VERSION;
  target.packageManager = target.packageManager ?? "npm";
  target.root = target.root ?? join("apps" as Path, target.name as Path);
  return target;
}

function generate(options: SubAppOptions) {
  return (context: SchematicContext) =>
    apply(url(join("../application/files" as Path, options.language)), [
      template({
        ...strings,
        ...options
      }),
      move(options.root as Path)
    ])(context);
}

/**
 * Record the application in the workspace configuration.
 *
 * The entry matches the `Project` shape the CLI reads: `type`, `root`, `sourceRoot`, `entryFile`.
 */
function registerProject(options: SubAppOptions): Rule {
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
      type: "application",
      root: options.root,
      sourceRoot: join(options.root as Path, "src" as Path),
      entryFile: "bootstrap.ts"
    };
    tree.overwrite(WORKSPACE_CONFIG, JSON.stringify(config, null, 2));
    return tree;
  };
}
