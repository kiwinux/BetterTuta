# Reporting a security vulnerability

Use [GitHub private vulnerability reporting](https://github.com/kiwinux/BetterTuta/security/advisories/new) for the desktop app, plugin host, installer or update verification. You can also open **Security → Advisories → Report a vulnerability** in this repository.

For a problem in a distributed plugin or the catalog, use [BetterTuta-Plugins’ reporting instructions](https://github.com/kiwinux/BetterTuta-Plugins/blob/main/SECURITY.md). If the issue crosses both repositories, describe both parts in one private report.

## What to include

- Affected installer or app version, Tuta Desktop version, operating system and CPU architecture.
- Relevant plugin IDs, versions and whether you can reproduce the problem in safe mode.
- The expected behavior, observed impact and shortest reproduction using sample data.
- Any redacted evidence or proposed fix that helps isolate the problem.

Keep sensitive details out of public issues, discussions and pull requests. Exclude credentials, private keys, PINs, real mail, session files and unredacted logs from reports.

## If the reporting option is unavailable

Maintainers must enable private vulnerability reporting when this repository is public. If the button is missing, ask for the feature to be enabled without sharing vulnerability details. See [GitHub’s private reporting guide](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately).

[Release and plugin security](docs/security.md) · [Contributing](CONTRIBUTING.md)
