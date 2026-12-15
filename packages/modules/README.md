<p align="center">
  <a href="https://typeix.com" target="blank">
    <img src="https://avatars.githubusercontent.com/u/38910665?s=200&v=4" width="120" alt="Typeix Logo" />
  </a>
</p>
<p align="center">
A progressive <a href="https://nodejs.org" target="_blank">Node.js</a>
tools for building efficient and scalable applications.
</p>

# @typeix/modules

[![Build Status][actions-img]][actions-url]
[![Coverage Status][coverage-img]][coverage-url]
![npm][npm-version-img]

# Modules
Package provides Modules API with Dependency Injection, A module is a class annotated with a `@Module()` decorator.
The `@Module()` decorator provides metadata information to ModuleInjector, that makes use of to organize application
module dependency graph.

![Tree Traversal](https://typeix.com/assets/module-object-tree.png)
Injector uses deep-tree left traversal algorithm to create application module instances,
that means that deepest three objects are created first.

Objects would be created in order  <br />
A -> C -> E -> D -> B -> H -> I -> G -> F <br />
if we illustrate that would look like:
```text
       A       H
     /   \     |
    C     E    I
     \   /     |
       D       G
       |      /
       B     /
        \   /
          F
```
You can easily extend application module decorator to provide custom metadata API in own projects,
due to large application graph application modules should be initialized once on application start or bootstrap time.

Installing:
```bash
npm i @typeix/modules @typeix/di --save
npm i @types/node typescript --save-dev
```
## Decorators
`@Module()` decorator contains metadata information of import modules, export providers and providers to be created. <br />
`imports` - can only contain modules or module imports <br />
`exports` - providers to be exported which are created or imported at module creation <br />
`providers` - list of providers that are created at module creation <br />
`shared_providers` - providers built once on the shared injector, visible from every module
```ts
export interface IModuleMetadata {
  imports?: Array<Function | IProvider>;
  exports?: Array<Function | IProvider>;
  providers?: Array<Function | IProvider>;
  shared_providers?: Array<Function | IProvider>;
}
```
Extending module decorator in custom projects can be done as following:
```ts
import {Module as AModule, IModuleMetadata as AIModuleMetadata} from "@typeix/modules";

export interface IModuleMetadata extends AIModuleMetadata {
    controllers?: Array<Function | IProvider>;
    path?: string;
}

export function Module(config: IModuleMetadata): ClassDecorator {
    if (!isArray(config.exports)) {
        config.exports = [];
    }
    return AModule(config);
}
```

## Usage
Once created asynchronously modules can be accessed via ModuleInjector , in example we can see that `ApplicationModuleD`
create providers AService and BService and exports them to other modules, what that means is
that same object reference will be provided to `ApplicationModuleC` or module with imports `ApplicationModuleD`,
however `ApplicationModuleB` will receive same instance of service `BService` but `AService` will be newly created object
since is defined as provider in `providers: [AService]`

```ts
import {Module, ModuleInjector} from "@typeix/modules";
import {Injector, Injectable, Inject} from "@typeix/di";

@Injectable
class AService {
}

@Injectable
class BService {
  @Inject() aService: AService;
  doWhatever() {}
}

@Module({
  providers: [AService, BService],
  exports: [AService, BService]
})
class ApplicationModuleD {
  @Inject() bService: BService;
  @Inject() aService: AService;
}
```
ApplicationModuleC implements ApplicationModuleD and BService, AService are same references exported from ApplicationModuleD.
```ts
@Module({
  imports: [ApplicationModuleD],
  exports: [AService, BService],
  providers: []
})
class ApplicationModuleC {
  @Inject() bService: BService;
  @Inject() aService: AService;
}
```
ApplicationModuleB implements ApplicationModuleC and BService is same reference however AService is new instance
of AService class, because it's provided as new provider on ApplicationModuleB.
```ts
@Module({
  imports: [ApplicationModuleC],
  providers: [AService]
})
class ApplicationModuleB {
  @Inject() bService: BService;
  @Inject() aService: AService;
}

```

Exported providers from an imported module are bound **before** the importing module's own providers are
constructed, so a provider declared in `providers` can inject a provider exported by an imported module. When
the importing module also declares the same token itself, the local declaration wins.


## ModuleInjector
**NOTE:** <br/> By default all providers are immutable, however you can define mutable provider keys. <br />
If provider is not mutable, and you are trying to create new instance of same provider on current ModuleInjector instance,
injector will throw error. Boot code that republishes a value it built itself — a transport replacing a service because
the caller passed another configuration — uses `Injector.override` instead of `set`.

### Async
Since version 8.x default Injector behavior is converted to async API, if you want to use sync api you need to use
`ModuleInjector.Sync.createAndResolve`  difference is that Async API supports Async providers,
it's allowed to use of async/await in factory and return Promises in value provider!

`ModuleInjector.createAndResolve(Class, sharedProviders)` special sharedProviders property will create all providers
which are provided and visible to all modules, however if module have same provider provided in `providers` module metadata,
new instance will be delivered to that module. `shared_providers` declared in any module of the import graph are collected
as well, so a package can publish one without the application listing it again.
```ts
class ModuleInjector {
    static createAndResolve(
      Class: Function | IProvider,
      sharedProviders: Array<Function | IProvider>,
      mutableKeys?: Array<any>,
      options?: {config?: unknown}
    ): Promise<ModuleInjector>;
    get(Class: Function | IProvider): any;
    getInjector(Class: Function | IProvider): Injector;
    getSharedInjector(): Injector | undefined;
    getBootstrapContributions(): {providers: Array<IProvider>; interceptors: Array<any>};
    has(Class: IProvider | Function): boolean;
    remove(Class: Function | IProvider): boolean;
    getAllMetadata(): Map<any, IModuleMetadata>;
    createAndResolveSharedProviders(
      providers: Array<Function | IProvider>,
      Class?: Function | IProvider,
      options?: {config?: unknown}
    ): Promise<Injector>;
    createAndResolve(Class: Function | IProvider, sharedInjector: Injector, mutableKeys?: Array<any>): Promise<Injector>;
    runBootstrapPhase(phase: "before-graph" | "after-graph", Class?: Function | IProvider, options?: {config?: unknown}): Promise<void>;
    createScope(providers?: Array<Function | IProvider>): ModuleScope;
    runInScope<T>(
      providers: Array<Function | IProvider>,
      work: (scope: ModuleScope) => Promise<T> | T
    ): Promise<T>;
}
```


Once modules are created by ModuleInjector all objects and references can be accessed via API
```ts
const injector = await ModuleInjector.createAndResolve(ApplicationModuleB);
```

### Sync API
Sync api is accessible via `ModuleInjector.Sync.createAndResolve(Class, sharedProviders)` or by simply importing `SyncModuleInjector`
```ts
class SyncModuleInjector {
    static createAndResolve(
      Class: Function | IProvider,
      sharedProviders: Array<Function | IProvider>,
      mutableKeys?: Array<any>,
      options?: {config?: unknown}
    ): SyncModuleInjector;
    get(Class: Function | IProvider): any;
    getInjector(Class: Function | IProvider): SyncInjector;
    getSharedInjector(): SyncInjector | undefined;
    getBootstrapContributions(): {providers: Array<IProvider>; interceptors: Array<any>};
    has(Class: IProvider | Function): boolean;
    remove(Class: Function | IProvider): boolean;
    getAllMetadata(): Map<any, IModuleMetadata>;
    createAndResolveSharedProviders(
      providers: Array<Function | IProvider>,
      Class?: Function | IProvider,
      options?: {config?: unknown}
    ): SyncInjector;
    createAndResolve(Class: Function | IProvider, sharedInjector: SyncInjector, mutableKeys?: Array<any>): SyncInjector;
    runBootstrapPhase(phase: "before-graph" | "after-graph", Class?: Function | IProvider, options?: {config?: unknown}): void;
    createScope(providers?: Array<Function | IProvider>): SyncModuleScope;
    runInScope<T>(providers: Array<Function | IProvider>, work: (scope: SyncModuleScope) => T): T;
}
```

In following example we can see sync api usage:
```ts
const injector = ModuleInjector.Sync.createAndResolve(ApplicationModuleB);
const dModule: ApplicationModuleD = injector.get(ApplicationModuleD);
const cModule: ApplicationModuleC = injector.get(ApplicationModuleC);
const bModule: ApplicationModuleB = injector.get(ApplicationModuleB);
bModule.myAction();
const bModuleInjector = injector.getInjector(ApplicationModuleB);
const bService = bModuleInjector.get(BService);
bService.doWhatever();
```
In example above injected service references are evaluated as true
```ts
const dModuleInjector = injector.getInjector(ApplicationModuleD);
const cModuleInjector = injector.getInjector(ApplicationModuleC);
const bModuleInjector = injector.getInjector(ApplicationModuleB);

bModuleInjector.get(BService) === cModuleInjector.get(BService)
bModuleInjector.get(BService) === dModuleInjector.get(BService)

cModuleInjector.get(AService) === dModuleInjector.get(AService)
bModuleInjector.get(AService) != cModuleInjector.get(AService)
bModuleInjector.get(AService) != dModuleInjector.get(AService)
```

## Shared providers

A provider that more than one module has to see is declared in `shared_providers`, and **any module may declare it**:
importing the module is enough. Shared providers are built once, before the module injectors exist, on the injector
every module injector is a child of:

```text
shared injector            <- shared_providers are built here
├── root module injector
├── feature module injector
└── imported module injector
```

Module injectors are siblings and `get()` only walks **upward**, so a value written on one module injector is invisible
to the others, while a value written on the shared injector is resolved from all of them. That is the rule to remember:
`shared_providers` for anything more than one module has to see, `providers` for everything else.

```ts
@Injectable()
class Clock {
}

@Module({shared_providers: [Clock], providers: []})
class ClockModule {
}

@Module({providers: []})
class FeatureModule {
}

@Module({imports: [ClockModule, FeatureModule], providers: []})
class ApplicationModule {
}
```

`FeatureModule` does not import `ClockModule`, and still resolves the same `Clock` instance - and so does the root
module.

Two modules may not declare **different** providers for one token: the boot fails naming both, because a duplicate
global binding is nearly always a mistake. Repeating the identical declaration is not a conflict, it is deduplicated,
which is why a transport can keep passing the root module's list while the graph declares it too.

## Bootstrap contributors

A package that has to build something from the finished graph - scan controllers, resolve application providers, read
the configuration - declares a bootstrap contributor instead of writing on module injectors after the fact:

```ts
import {addBootstrapContributors} from "@typeix/modules";

addBootstrapContributors(ApplicationModule, {
  before: [({shared}) => [{provide: Config, useFactory: () => buildConfig(shared)}]],
  after: [({moduleInjector, injector}) => ({
    providers: [{provide: ToolSet, useFactory: () => scanTools(moduleInjector)}],
    interceptors: [{provide: AuditInterceptor, useValue: new AuditInterceptor(injector)}]
  })]
});
```

| phase | when it runs | what the context holds |
|---|---|---|
| `before-graph` | after the declared shared providers are built, before any module injector exists | `shared`, `isSync`, `rootClass`, `config` |
| `after-graph` | once the whole import graph is built | the above plus `moduleInjector` and the root module `injector` |

Rules that matter:

- **Declarations win over contributions.** A token listed in `shared_providers` is never replaced by a contributor.
- **The module closest to the root wins** when two modules contribute the same token: contributors run dependencies
  first, the root module last.
- **`interceptors` is opaque here.** `@typeix/modules` only carries the list; `@typeix/resty` reads it into
  `ServerConfig.interceptors`, which is how a package installs an application wide interceptor without a metadata key
  of its own.
- **The sync injector refuses a `Promise`.** `SyncModuleInjector` does not await, so a contributor returning one fails
  the boot instead of publishing an unresolved value.
- **A contributor is per class and per phase.** `addBootstrapContributors` accumulates, so a decorator applied twice
  adds to the list rather than replacing it.

## Scoped execution outside a request

A request gets a child injector per controller invocation. Background work — jobs, queue consumers, scheduled tasks —
needs the same wiring without an HTTP request. `createScope` and `runInScope` give it the same shape: one child
injector per module, created lazily, carrying context values such as a tenant, and always disposed:

```ts
await moduleInjector.runInScope(
  [{provide: TenantContext, useValue: {id: "tenant-a"}}],
  async scope => {
    const worker = await scope.resolve(InvoiceWorker);
    await worker.run();
  }
);
```

`runInScope` wraps `createScope` and disposes the scope in `finally`. A scope exposes:

| Method | Behaviour |
|---|---|
| `resolve(Class, moduleClass?)` | build the provider in the scoped child injector of the module declaring it; a shared provider resolves to its existing singleton |
| `get(token, moduleClass?)` | read a token from the scoped child (context values included), its module injector or the shared injector |
| `has(token)` | whether the token is visible from the scope |
| `injectorFor(moduleClass)` | the child injector of a module, created and populated with the context providers on first use |
| `dispose()` | destroy and detach every child injector; idempotent |

`moduleClass` can be omitted: `resolve`, `get` and `has` look up which module declares the token from the graph
metadata.

**What the scope can see.** Context providers are installed on the scoped child injectors, so classes built through
`scope.resolve` — and their `@Inject()` dependencies — see them. Module `providers` are still built eagerly at boot on
the module injector; a scope does not rebuild or re-scope an already-built module singleton. Put the context token on a
class that is created in the scope, or inject it into a provider the scope builds. Concurrent scopes do not share
children, so a tenant value written in one scope is not visible in another.

`SyncModuleInjector` has the synchronous twin `SyncModuleScope`. Its `runInScope` calls the callback synchronously and
returns its value; when the callback returns a Promise the scope is disposed after that Promise settles and the Promise
is returned. The standalone helpers `runAsyncScope(moduleInjector, providers, work)` and
`runSyncScope(moduleInjector, providers, work)` do the same without the method form.

## Injector API

Both `ModuleInjector` and `ModuleInjector.Sync` extend the same base and expose:

| Method | Behaviour |
|---|---|
| `get(Class)` | the module instance |
| `getInjector(Class)` | the `Injector` that owns the module, `undefined` when unknown |
| `getSharedInjector()` | the injector shared providers live on, `undefined` before the graph is built |
| `getBootstrapContributions()` | what the contributors published, `{providers, interceptors}` |
| `has(Class)` | is the module initialised |
| `remove(Class)` | destroys the module injector, returns `false` for a module that was never initialised |
| `getAllMetadata()` | `Map<moduleClass, IModuleMetadata>` of every initialised module |
| `createAndResolve(Class, sharedInjector, mutableKeys?)` | initialise a module |
| `createAndResolveSharedProviders(providers, Class?, options?)` | build the shared injector from the graph declarations and an explicit list |
| `createScope(providers?)` | create a `ModuleScope` (or `SyncModuleScope`) with context providers for work outside a request |
| `runInScope(providers, work)` | run `work(scope)` and dispose the scope afterwards |
| `ModuleInjector.createAndResolve(Class, sharedProviders, mutableKeys?, options?)` | build a whole graph and run both bootstrap phases |

Two details that matter:

- **`remove()` returns `false` instead of throwing** when the module was never initialised. It used to dereference
  `undefined` and throw a `TypeError`.
- **`getAllMetadata()` returns a copy.** Clearing or mutating the returned `Map` does not affect the injector. All
  internal consumers only iterate it.

`options` is `{config}`, handed to the bootstrap contributors untouched: `@typeix/modules` never reads it, a transport
puts its own server configuration there.

## How imports and exports are resolved

`processImportsAndExports` walks `imports` depth first, initialises each module once, then re-exports what the imported
module lists in `exports` by binding the exported token to the resolved instance:

```ts
providers = shiftLeft(providers, verifyProviders(exportedConfig.exports).map(exportedProvider => ({
  provide: exportedProvider.provide,
  useValue: this.getInjector(importedProvider).get(exportedProvider.provide)
})));
```

`shiftLeft` merges two provider lists keeping `source` precedence, so a locally declared provider always wins over an
exported one with the same token. `shiftRight` does the same but puts `source` last. Both use a `Set` for the token
comparison, so merging is linear instead of quadratic.

A module can only export what it declares itself. Re-exporting an import requires listing it in `exports` explicitly.
Exporting a token the module does not provide fails the boot with `No provider <token>`.

### What fails the boot

| declaration | error |
|---|---|
| a module importing itself, or an import cycle | `Circular module import: A -> B -> A` |
| an import that is not a class | `Module <token> is not a class, only a class decorated with @Module...` |
| an import without `@Module` metadata | `Module <Name> is not decorated with @Module...` |
| the same module initialised twice | `Module <Name> is already initialized` |
| two modules declaring one shared token differently | `Shared provider <token> is declared in both A and B` |
| an export the module does not provide | `No provider <token>` |

A cycle used to recurse until the stack ran out. The walk in progress knows the path, so the error names it.

## Boot cost

Measured on Node 26, a root importing N feature modules that each declare one provider and export it (median of 15
runs, `ModuleInjector.createAndResolve` including the shared-provider walk and both bootstrap phases):

| imports | boot |
|---|---|
| 50 | 0.31 ms |
| 100 | 0.52 ms |
| 200 | 1.17 ms |
| 400 | 3.19 ms |

Near linear for a realistic graph, though not asymptotically linear: every import merges its exported providers into the
list being built, so N imports that each export one provider copy the list N times — `O(N²)` in the number of imports.
A hundred modules boot in about half a millisecond, so module-level injection is not a bottleneck; a graph in the
hundreds is still a few milliseconds.

`createAndResolveSharedProviders` resolves shared providers **sequentially**. That is required for dependency order,
not an oversight.


[actions-url]: https://github.com/typeix/typeix/actions/workflows/ci.yml
[actions-img]: https://github.com/typeix/typeix/actions/workflows/ci.yml/badge.svg
[npm-version-img]: https://img.shields.io/npm/v/@typeix/modules
[coverage-img]: https://coveralls.io/repos/github/typeix/typeix/badge.svg?branch=main
[coverage-url]: https://coveralls.io/github/typeix/typeix?branch=main
