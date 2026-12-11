<p align="center">
  <a href="https://typeix.com" target="blank">
    <img src="https://avatars.githubusercontent.com/u/38910665?s=200&v=4" width="120" alt="Typeix Logo" />
  </a>
</p>
<p align="center">
A progressive <a href="https://nodejs.org" target="_blank">Node.js</a>
tools for building efficient and scalable applications.
</p>

# @typeix/cli
[![Build Status][actions-img]][actions-url]
[![Coverage Status][coverage-img]][coverage-url]
![npm][npm-version-img]

# Description
The Typeix CLI is a command-line interface tool that helps you to initialize, develop, and maintain
your Typeix applications.

# Installation
```shell
npm install -g @typeix/cli
```

# Commands

The binary is `typeix`:

```bash
typeix new my-app        # scaffold a new application
typeix generate <name>   # run a schematic, e.g. controller, service, module
typeix add <library>     # add a library to the project
typeix remove <library>  # remove a library
typeix update            # update dependencies
typeix build             # build the project
typeix start             # start the project
typeix info              # print environment information
```

`typeix generate` delegates to [`@typeix/schematics`](../schematics), which provides the
`application`, `sub-app`, `library`, `module`, `controller`, `service`, `provider`, `class`,
`decorator` and `interceptor` generators.

# Requirements

- Node.js `^26.0.0`

# Usage
Learn more in the official documentation.

## Support
Typeix is an MIT-licensed open source project. It can grow thanks to the sponsors and support by the amazing backers. 
If you'd like to join them, please [read more here](https://docs.typeix.com/support).

## Stay in touch
* Author - [Igor Ivanovic](https://twitter.com/igorzg1987)
* Website - [https://typeix.com](https://typeix.com)
* Twitter - [@typeixframework](https://twitter.com/typeixframework)

## License

Typeix is [MIT licensed](../../LICENSE).

[actions-url]: https://github.com/typeix/typeix/actions/workflows/ci.yml
[actions-img]: https://github.com/typeix/typeix/actions/workflows/ci.yml/badge.svg
[npm-version-img]: https://img.shields.io/npm/v/@typeix/cli
[coverage-img]: https://coveralls.io/repos/github/typeix/typeix/badge.svg?branch=main
[coverage-url]: https://coveralls.io/github/typeix/typeix?branch=main
