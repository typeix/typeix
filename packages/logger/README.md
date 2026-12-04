<p align="center">
  <a href="https://typeix.com" target="blank">
    <img src="https://avatars.githubusercontent.com/u/38910665?s=200&v=4" width="120" alt="Typeix Logo" />
  </a>
</p>
<p align="center">
A progressive <a href="https://nodejs.org" target="_blank">Node.js</a>
tools for building efficient and scalable applications.
</p>

# @typeix/logger 

[![Build Status][actions-img]][actions-url]
[![Coverage Status][coverage-img]][coverage-url]
![npm][npm-version-img]

# Logger

Resty comes with a built-in [Pino](https://github.com/pinojs/pino) logger wrapper which is used during application
bootstrapping such as displaying scanned routing info (i.e., system logging, bootstrap errors).

You can fully control the behavior of the logging system:

* disable logging entirely
* specify the log level of detail (e.g., display errors, warnings, debug information, etc.)
* customize the default logger by extending it
* create your own custom implementation, to log your own application-level events and messages.

For more advanced logging functionality, you can make use of any Node.js logging package, such
as [Winston](https://github.com/winstonjs/winston), to implement a completely custom, production grade logging system.

## Usage
```ts
interface LoggerOptions {
  options: pino.LoggerOptions;
  stream?: pino.DestinationStream;
}
const options: LoggerOptions = {
    options: {
        level: "error"
    }
};
const logger = new Logger(options);
logger.info({id: 1, whatever: 2}, "Some nice custom message");
```

## Methods

`Logger` wraps the pino instance and returns `this`, so calls chain. `trace`, `debug`, `info`, `warn`, `error`,
`fatal` and `silent` all accept pino's `(obj?, msg?, ...interpolation)` arguments.

## `isLevelEnabled(level)`

```ts
if (logger.isLevelEnabled("debug")) {
  logger.debug(`Router.add ${path} for controller ${name} on method ${method}`);
}
```

Check this before building an expensive message on a hot path. A discarded log still costs the wrapper call plus pino's
own level check, and the template string is evaluated *before* the call — measured at ~1.1 µs per discarded `info`,
enough to matter when it runs once per route during boot.

`@typeix/resty`, `@typeix/resty-ws` and `@typeix/resty-socket-io` use it exactly this way: per-route registration is
logged at `debug`, with the level checked once per loop rather than once per item.

## Log levels used by the framework

| Level | What you get |
|---|---|
| `info` | bootstrap summary, server listening |
| `debug` | one line per registered route and per socket controller |
| `error` | bootstrap failures |

Set `level: "debug"` to get the route registration lines back. At `info` they are no longer printed, which keeps
production boot output to a handful of lines instead of one per route.


[actions-url]: https://github.com/typeix/typeix/actions/workflows/ci.yml
[actions-img]: https://github.com/typeix/typeix/actions/workflows/ci.yml/badge.svg
[npm-version-img]: https://img.shields.io/npm/v/@typeix/logger
[coverage-img]: https://coveralls.io/repos/github/typeix/typeix/badge.svg?branch=main
[coverage-url]: https://coveralls.io/github/typeix/typeix?branch=main
