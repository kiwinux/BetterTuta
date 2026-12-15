# Contributing to BetterTuta

Start with the [documentation index](docs/README.md) and [repository layout](docs/filesystem.md). Changes to the loader, manager, runtime, desktop integration and updater belong here. Submit individual themes and plugins to [BetterTuta-Plugins](https://github.com/kiwinux/BetterTuta-Plugins/blob/main/CONTRIBUTING.md).

## Report a problem

For vulnerabilities use [private reporting](SECURITY.md). For other bugs, provide the operating system, architecture, BetterTuta version, Tuta Desktop version, steps, expected result and actual result. Include relevant plugin IDs and versions. If safe to do so, compare with [safe mode](docs/troubleshooting.md#the-app-will-not-start). Remove personal information from examples, screenshots and logs.

## Make a change

1. Create a branch from the current default branch. [Prepare the workspace](docs/build.md#prepare-the-workspace) before building.
2. Keep changes focused on one behavior. Put BetterTuta source in `src/`. Keep changes to upstream Tuta in a focused patch under `patches/` and register new patches in `scripts/prepare.mjs` in application order.
3. Reuse Tuta components, icons, layout and keyboard behavior. Put new interface strings in `src/i18n/en.json` and maintain the same keys and named placeholders in every locale. Follow the Tuta display language with English as fallback. Write code, examples and documentation in English.
4. Add a test for affected behavior when practical. Update the [guides](docs/README.md) if a workflow or public API changes.
5. Keep generated builds, profiles, logs and secrets out of the change.

## Verify the result

| Change | Checks |
| --- | --- |
| Documentation | Follow links and anchors, check file paths and run changed examples where possible. |
| Runtime or plugin API | Run `npm test`. Check activation, cleanup, reactivation and interactions across contexts. |
| Settings, console or plugin UI | Use an [isolated profile](docs/build.md#run-an-isolated-profile) and the [Windows application tests](docs/build.md#windows-installation-and-local-build). Check focus, keyboard controls, themes and translated text. |
| Patches or packaging | Apply the changes to the pinned revision. Build the affected target and check startup and the relevant package properties. |
| Update verification | Exercise both accepted and rejected inputs, including altered metadata and incorrect file hashes. |

## Open a pull request

Explain the user-visible change and how to reproduce it. List the checks you ran, the platform you tested and any gaps. For UI changes include a screenshot with sample data. Call out changes to profile data, network requests or plugin compatibility.

[Documentation](docs/README.md) · [Instructions for coding agents](AGENTS.md)
