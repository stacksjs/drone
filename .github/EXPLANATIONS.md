# CI/CD Configurations

This folder contains GitHub configurations for the project:

- GitHub Actions (`./workflows`)
  - [CI](./workflows/ci.yml) - lint, typecheck, docs build, Python camera checks, C++17 firmware build/tests, unit/integration suites and browser qualifications
  - [Buddy Bot](./workflows/buddy-bot.yml) - scheduled dependency update PRs
  - [ArduCopter Services](./workflows/arducopter-services.yml) and [PX4 Services](./workflows/px4-services.yml) - containerized SITL qualification workflows
  - [Survey ARM64](./workflows/survey-arm64.yml) - Raspberry Pi ARM64 survey benchmarks

This folder also contains issue templates under `./ISSUE_TEMPLATE`.

## Contributing

Please review the [Contributing Guide](https://github.com/stacksjs/contribute) for details.

## Community

For help, discussion about best practices, or any other conversation that would benefit from being searchable:

[Discussions on GitHub](https://github.com/stacksjs/drone/discussions)

For casual chit-chat with others using this package:

[Join the Stacks Discord Server](https://stacksjs.com/discord)

## License

The MIT License (MIT). Please see [LICENSE](../LICENSE.md) for more information.
