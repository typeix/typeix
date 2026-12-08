export interface SchematicEntry {
  name: string;
  alias: string;
  description: string;
}

export const schematics: Array<SchematicEntry> = [
  {
    name: "application",
    alias: "application",
    description: "Generate a new application workspace"
  },
  {
    name: "controller",
    alias: "ctl",
    description: "Generate a controller declaration"
  },
  {
    name: "interceptor",
    alias: "int",
    description: "Generate an interceptor declaration"
  },
  {
    name: "module",
    alias: "mdl",
    description: "Generate a module declaration"
  },
  {
    name: "provider",
    alias: "prv",
    description: "Generate a provider declaration"
  },
  {
    name: "service",
    alias: "srv",
    description: "Generate a service declaration"
  },
  {
    name: "class",
    alias: "cls",
    description: "Generate a plain class"
  },
  {
    name: "decorator",
    alias: "dec",
    description: "Generate a decorator declaration"
  },
  {
    name: "library",
    alias: "lib",
    description: "Generate a shared library in a workspace"
  },
  {
    name: "sub-app",
    alias: "sub",
    description: "Generate an application inside a workspace"
  },
  {
    name: "angular-app",
    alias: "ng",
    description: "Generate an Angular client application"
  }
];
