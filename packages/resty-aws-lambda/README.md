<p align="center">
  <a href="https://typeix.com" target="blank">
    <img src="https://avatars.githubusercontent.com/u/38910665?s=200&v=4" width="120" alt="Typeix Logo" />
  </a>
</p>
<p align="center">
A progressive <a href="https://nodejs.org" target="_blank">Node.js</a>
framework for building scalable applications.
</p>

# @typeix/resty-aws-lambda

[![Build Status][actions-img]][actions-url]
[![Coverage Status][coverage-img]][coverage-url]
![npm][npm-version-img]

* [Typeix Official && Documentation](https://typeix.com)
* `@typeix/resty-aws-lambda` is the lambda adapter for a resty server

## Requirements

- Node.js `^26.0.0`
- `@typeix/resty` `^9.0.0`

## Installing

```bash
npm i @typeix/resty-aws-lambda
```

## API

| Export | Purpose |
|---|---|
| `lambdaServer(ApplicationModule)` | returns an AWS Lambda handler wrapping the resty application |
| `isGatewayProxyEvent(event)` | is the event an API Gateway proxy event |
| `isGatewayProxyAuthEvent(event)` | is the event an API Gateway proxy event with an authorizer |
| `LambdaEvent()` | parameter decorator injecting the current Lambda event |
| `LambdaContext()` | parameter decorator injecting the current Lambda context |

The adapter builds the resty application once, then reuses it across invocations, so the module graph and every
singleton provider are created on the first (cold) invocation only.

# Starters
* TBD

## Example Usage
```ts
import {
  Controller, Inject, ResolvedRoute,
  GET, POST, OnError, RootModule, Logger, Router
} from "@typeix/resty";
import {lambdaServer} from "@typeix/resty-aws-lambda";

// define controller
@Controller({
  path: "/"
})
class HomeController {

  @Inject()
  private request: IncomingMessage;

  @Inject()
  private response: ServerResponse;

  @ResolvedRoute()
  private route: IResolvedRoute;

  @GET()
  actionGet() {
    return this.route.method.toUpperCase() + " ACTION";
  }

  @POST()
  actionAjax(body: Buffer) {
    return JSON.stringify(body.toString());
  }

  @OnError("*")
  errorCase() {
    return "FIRE ERROR CASE";
  }

  @GET("redirect")
  actionRedirect() {
    this.response.setHeader("Location", "/mypage");
    this.response.writeHead(307);
    this.response.end();
  }
}

// DEFINE MODULE 
@RootModule({
  imports: [], // here you can import other modules
  shared_providers: [
    {
      provide: Logger,
      useFactory: () => new Logger(Logger.defaultConfig("info"))
    },
    Router
  ],
  providers: [],
  controllers: [HomeController]
})
class ApplicationModule {}

// CREATE SERVER
export const handler = lambdaServer(ApplicationModule);
```

[actions-url]: https://github.com/typeix/typeix/actions/workflows/ci.yml
[actions-img]: https://github.com/typeix/typeix/actions/workflows/ci.yml/badge.svg
[npm-version-img]: https://img.shields.io/npm/v/@typeix/resty-aws-lambda
[coverage-img]: https://coveralls.io/repos/github/typeix/typeix/badge.svg?branch=main
[coverage-url]: https://coveralls.io/github/typeix/typeix?branch=main
