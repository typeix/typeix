<p align="center">
  <a href="https://typeix.com" target="blank">
    <img src="https://avatars.githubusercontent.com/u/38910665?s=200&v=4" width="120" alt="Typeix Logo" />
  </a>
</p>
<p align="center">
A progressive <a href="https://nodejs.org" target="_blank">Node.js</a>
tools for building efficient and scalable applications.
</p>

# @typeix/schematics
[![Build Status][actions-img]][actions-url]
[![Coverage Status][coverage-img]][coverage-url]
![npm][npm-version-img]

# Description
Angular-style schematics that scaffold Typeix code. These are the generators used by
[`@typeix/cli`](../cli), and they can also be run directly with the Angular CLI tooling or programmatically.

# Installation
```shell
npm install -g @typeix/schematics
```

# Generators

| Name | Produces |
|---|---|
| `application` | a new application |
| `sub-app` | an application inside an existing workspace |
| `library` | a shared library |
| `module` | a `@Module()` class |
| `controller` | a `@Controller()` class |
| `service` | an injectable service |
| `provider` | a provider |
| `class` | a plain class |
| `decorator` | a decorator |
| `interceptor` | a request or method interceptor |

# Usage

```bash
typeix generate controller users
ng generate @typeix/schematics:controller users
```

Learn more in the official documentation.

## Support
Typeix is an MIT-licensed open source project. It can grow thanks to the sponsors and support by the amazing backers. 
If you'd like to join them, please [read more here](https://docs.typeix.com/support).

## Stay in touch
* Website - [https://typeix.com](https://typeix.com)
* Twitter - [@typeixframework](https://twitter.com/typeixframework)

## License

Typeix is [MIT licensed](../../LICENSE).

[actions-url]: https://github.com/typeix/typeix/actions/workflows/ci.yml
[actions-img]: https://github.com/typeix/typeix/actions/workflows/ci.yml/badge.svg
[npm-version-img]: https://img.shields.io/npm/v/@typeix/schematics
[coverage-img]: https://coveralls.io/repos/github/typeix/typeix/badge.svg?branch=main
[coverage-url]: https://coveralls.io/github/typeix/typeix?branch=main
