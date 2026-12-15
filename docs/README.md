# BetterTuta documentation

## Using the app

| I want to… | Read |
| --- | --- |
| Install BetterTuta or switch from Tuta Desktop | [User guide](user-guide.md#install-bettertuta) |
| Verify an installer or portable ZIP | [Verify a download](security.md#verify-a-download) |
| Install a plugin and decide whether to enable it | [Plugin manager](user-guide.md#try-a-plugin) · [What a plugin can access](security.md#what-a-plugin-can-access) |
| Find installed plugins, settings and logs | [Open a plugin folder](user-guide.md#open-a-plugin-folder) · [Paths by operating system](filesystem.md#profile-data) |
| Move plugins and settings to another profile | [Backups](user-guide.md#back-up-and-restore) |
| Recover after a plugin prevents startup | [Troubleshooting](troubleshooting.md#the-app-will-not-start) |
| Learn how to use a specific plugin | [Plugin gallery](https://github.com/kiwinux/BetterTuta-Plugins#plugin-gallery) |

## Writing a plugin

1. [Create a local plugin](plugin-development.md#your-first-plugin) and check that it starts and stops.
2. [Describe the package](plugin-development.md#plugin-packages), declare what it accesses and choose the right execution area.
3. Look up [API signatures and examples](plugin-api.md) as you work.
4. Read the [catalog review guidelines](https://github.com/kiwinux/BetterTuta-Plugins/blob/main/docs/review-guidelines.md) before submitting a package.

## Working on BetterTuta

- [Build from source](build.md) covers platform requirements, local builds and testing with an isolated profile.
- [Repository layout](filesystem.md) locates source files, generated files and profile data.
- [Plugin architecture](modding-architecture.md) follows a plugin through startup, execution, updates and recovery.
- [Contributing](../CONTRIBUTING.md) explains where to propose changes and how to verify them.
- [Report a vulnerability](../SECURITY.md) explains how to send sensitive findings privately.
