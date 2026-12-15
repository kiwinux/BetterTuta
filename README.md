<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/kiwinux/BetterTuta/refs/heads/main/assets/logo-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/kiwinux/BetterTuta/refs/heads/main/assets/logo-light.png">
    <img src="assets/logo-light.png" width="420" alt="BetterTuta — An unofficial fork of Tuta Desktop">
  </picture>
</p>

<p align="center">
  BetterTuta’s plugin loader works a bit like Tampermonkey for websites. It lets plugins customize Tuta Desktop without requiring changes to Tuta’s source code.
</p>

<p align="center">
  Plugins can change the look of the inbox, switch a draft between HTML and plain text, or sign and encrypt mail with GnuPG.
</p>

<p align="center">
  <a href="https://github.com/kiwinux/BetterTuta/releases/latest"><img src="https://img.shields.io/badge/Windows-x64-246CA7?style=flat-square&amp;labelColor=343B46&amp;logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxNiAxNiI%2BPHBhdGggZmlsbD0id2hpdGUiIGQ9Ik0wIDBoNy41djcuNUgwek04LjUgMEgxNnY3LjVIOC41ek0wIDguNWg3LjVWMTZIMHpNOC41IDguNUgxNlYxNkg4LjV6Ii8%2BPC9zdmc%2B&amp;logoColor=white" height="22" alt="Download BetterTuta for Windows x64"></a>
  <a href="https://github.com/kiwinux/BetterTuta/releases/latest"><img src="https://img.shields.io/badge/macOS-ARM64_%C2%B7_x64-63567E?style=flat-square&amp;labelColor=343B46&amp;logo=apple&amp;logoColor=white" height="22" alt="Download BetterTuta for macOS on ARM64 or x64"></a>
  <a href="https://github.com/kiwinux/BetterTuta/releases/latest"><img src="https://img.shields.io/badge/Linux-ARM64_%C2%B7_x64-896019?style=flat-square&amp;labelColor=343B46&amp;logo=linux&amp;logoColor=white" height="22" alt="Download BetterTuta for Linux on ARM64 or x64"></a>
  <a href="https://github.com/tutao/tutanota/commit/ace6a3d4f22a412607271636b0564d0ac19ea59c"><img src="https://img.shields.io/badge/Tuta-376.261210.1-850122?style=flat-square&amp;labelColor=343B46&amp;logo=tuta&amp;logoColor=white" height="22" alt="Based on Tuta Desktop 376.261210.1"></a>
  <a href="https://github.com/kiwinux/BetterTuta-Plugins"><img src="https://img.shields.io/badge/Plugins-Catalog-236D60?style=flat-square&amp;labelColor=343B46&amp;logo=github&amp;logoColor=white" height="22" alt="Browse the plugin catalog"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPL_v3-395F86?style=flat-square&amp;labelColor=343B46" height="22" alt="License GPL v3"></a>
</p>

<p align="center">
  <strong>
    <a href="https://github.com/kiwinux/BetterTuta/releases/latest">Download</a> ·
    <a href="#screenshots">Screenshots</a> ·
    <a href="#getting-started">Getting started</a> ·
    <a href="#features">Features</a> ·
    <a href="#before-you-use-bettertuta">Before you use it</a> ·
    <a href="#public-build-record">Build record</a> ·
    <a href="#architecture">Architecture</a> ·
    <a href="docs/README.md">Documentation</a>
  </strong>
</p>

<p align="center">
  <a href="screenshots/installed-plugins.png"><img src="screenshots/installed-plugins.png" width="760" alt="Installed plugins in BetterTuta settings, with Harbor Dusk and Mail Text Editor Plus enabled and Apricot Paper and OpenPGP disabled"></a>
  <br>
  <em>Manage installed plugins under Settings → BetterTuta.</em>
</p>

## Screenshots

<table>
  <tr>
    <td align="center"><a href="screenshots/harbor-dusk-inbox.png"><img src="screenshots/harbor-dusk-inbox.png" width="390" alt="Alex’s inbox in Harbor Dusk, with mail folders, the message list, and Mira’s design review email open in the reading pane"></a><br><strong>Harbor Dusk theme</strong></td>
    <td align="center"><a href="screenshots/default-composer.png"><img src="screenshots/default-composer.png" width="390" alt="Mail Text Editor Plus showing an HTML draft over the inbox, with the formatting toolbar, a link, and a bulleted agenda"></a><br><strong>Mail Text Editor Plus (HTML)</strong></td>
  </tr>
  <tr>
    <td align="center"><a href="screenshots/openpgp-compose.png"><img src="screenshots/openpgp-compose.png" width="390" alt="An OpenPGP draft with Mira’s encryption key and Alex’s signing key selected"></a><br><strong>Select OpenPGP keys</strong></td>
    <td align="center"><a href="screenshots/openpgp-read.png"><img src="screenshots/openpgp-read.png" width="390" alt="Mira’s decrypted email in the reading pane, with a valid signature and the signing key fingerprint"></a><br><strong>Decrypt and verify OpenPGP mail</strong></td>
  </tr>
  <tr>
    <td align="center"><a href="screenshots/plugin-catalog.png"><img src="screenshots/plugin-catalog.png" width="390" alt="BetterTuta selected in the settings sidebar, with the Browse plugins tab showing installable themes and mail plugins"></a><br><strong>Browse plugins</strong></td>
    <td align="center"><a href="screenshots/openpgp-permissions.png"><img src="screenshots/openpgp-permissions.png" width="390" alt="OpenPGP plugin details showing which mail data the plugin reads and why"></a><br><strong>Review plugin permissions</strong></td>
  </tr>
</table>

## Getting started

Latest release **v1.0.0** · Based on Tuta Desktop **v376.261210.1** · [View releases](https://github.com/kiwinux/BetterTuta/releases/latest)

| Platform | Architecture | Package |
| --- | --- | --- |
| Windows | x64 | [`BetterTuta-1.0.0-Windows-x64.exe`](https://github.com/kiwinux/BetterTuta/releases/download/v1.0.0/BetterTuta-1.0.0-Windows-x64.exe) |
| Windows (portable) | x64 | [`BetterTuta-1.0.0-Windows-x64.zip`](https://github.com/kiwinux/BetterTuta/releases/download/v1.0.0/BetterTuta-1.0.0-Windows-x64.zip) |
| macOS | Apple silicon and Intel | [`BetterTuta-1.0.0-macOS-universal.dmg`](https://github.com/kiwinux/BetterTuta/releases/download/v1.0.0/BetterTuta-1.0.0-macOS-universal.dmg) |
| Linux | x64 | [`BetterTuta-1.0.0-Linux-x86_64.AppImage`](https://github.com/kiwinux/BetterTuta/releases/download/v1.0.0/BetterTuta-1.0.0-Linux-x86_64.AppImage) |
| Linux | ARM64 | [`BetterTuta-1.0.0-Linux-arm64.AppImage`](https://github.com/kiwinux/BetterTuta/releases/download/v1.0.0/BetterTuta-1.0.0-Linux-arm64.AppImage) |

[Verify a download](docs/security.md#verify-a-download) · [Installation and updates](docs/user-guide.md) · [Troubleshooting](docs/troubleshooting.md)

**BetterTuta reuses the existing Tuta Desktop profile.** There’s no need to uninstall Tuta Desktop first. On Windows, the installer replaces it in place.

Quit Tuta Desktop before installation. Windows and macOS may ask for approval on first launch.

- **On Windows**, run the unsigned installer. If SmartScreen labels it an unrecognized app and offers a choice, select **More info → Run anyway**. [About SmartScreen](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation)
- **On macOS**, copy the app from the DMG into Applications and try opening it once. The app uses an ad hoc signature and has no Apple Developer ID signature. If macOS says it can’t verify the developer, go to **System Settings → Privacy & Security → Open Anyway** and confirm. [Apple’s first-launch guide](https://support.apple.com/en-us/102445)
- **On Linux**, make the downloaded AppImage executable in its file properties, then open it. [AppImage quickstart](https://docs.appimage.org/introduction/quickstart.html)

Open **Settings → BetterTuta → Installed plugins** to manage the [eight bundled plugins](#bundled-plugins). Use **Browse plugins** to find more.

## Features

### Bundled plugins

BetterTuta includes eight plugins. A new profile enables seven of them on first launch.

| Plugin | Initial state | What changes |
| --- | --- | --- |
| Mail Text Editor Plus | Enabled | Reads and edits drafts, adds formatting controls and applies your HTML or plain text choice when sending. |
| Screen Transitions | Enabled | Animates section and calendar changes while respecting reduced motion by default. |
| Apricot Paper, Copper Eclipse, Harbor Dusk, Iris Mist and Pine Glass | Enabled | Each theme appears under **Settings → Appearance → Switch color theme**. The current theme stays selected until you choose another. |
| OpenPGP | Disabled | To use it, [install GnuPG](https://github.com/kiwinux/BetterTuta-Plugins/blob/main/plugins/openpgp/README.md#before-you-start), review the permissions and enable the plugin. |

Use the plugin manager to [update, disable or remove](docs/user-guide.md#default-plugins) any bundled plugin.

### Desktop features

| Feature | How it works |
| --- | --- |
| Plugin manager | Search and filter the catalog, install a package, and enable, disable, reload, or remove it from Settings. |
| Plugin details | Check supported Tuta versions, release notes, declared permissions, and any privacy information the author provides. |
| Local installation | Select a local JavaScript file or a package’s `plugin.json`. |
| Plugin updates | Update manually or turn on automatic updates. The manager preserves settings and prompts for a reload or restart when needed. |
| Backup and restore | Export or import plugin packages as a ZIP and plugin settings as JSON. |
| Compatibility and recovery | Choose how to handle a version mismatch, see which releases are blocked for security reasons, or start in safe mode with plugins disabled. |
| Plugin console | Open **Settings → BetterTuta → Menu → View plugin logs** or press `Ctrl+Shift+I`. Filter logs by plugin or severity and inspect JavaScript results in the current mail window. **Save logs to disk** is off by default. |
| Desktop app updates | The in-app updater checks the signed release manifest and verifies the downloaded package’s size and SHA-512 hash before installation. |

---

<a name="before-you-use-bettertuta"></a>

## ⚠️ Before you use BetterTuta

BetterTuta is an unofficial Tuta Desktop client with a plugin system inspired by [BetterDiscord](https://github.com/BetterDiscord).

**Plugins in the mail window can read messages after [Tuta decrypts them](https://tuta.com/encryption).** A plugin that modifies the composer can also change drafts before sending. Install plugins only from trusted sources and review [what each plugin can access](docs/security.md#what-a-plugin-can-access).

Organizations that require the official client should use [Tuta Desktop](https://tuta.com/#download).

> **Disclaimer**
>
> The developer assumes no responsibility for any issues arising from the use of BetterTuta or BetterTuta-Plugins. The user bears full responsibility.

## What goes in the plugin catalog?

These rules apply to every plugin listed in **Browse plugins**.

- **Source code.** Each submission includes the source for the exact version users install, instructions and tested Tuta versions.
- **Executable code.** Reviewers must be able to trace each binary to its source and build steps. Plugins may not download executable code during installation or at runtime.
- **Data access.** Authors disclose what data the plugin uses, where it goes and why. For example, an online key lookup can reveal a recipient’s address to a key server.
- **Updates.** The same rules apply to each new version. BetterTuta blocks unsafe versions and shows the reason in the plugin details.

## Public build record

GitHub Actions builds the desktop packages. Public release notes link to the source commit and workflow run. The Windows EXE, Windows portable ZIP, macOS DMG and both Linux AppImages each have a separate build attestation. The maintainer signs one [manifest covering all five downloads](docs/security.md#verify-a-download) with OpenPGP.

[Build from source](docs/build.md) · [Verify a download](docs/security.md#verify-a-download)

---

## Architecture

Each build starts from a pinned Tuta Desktop commit. BetterTuta leaves the original checkout untouched and applies patches to a separate build copy for the plugin loader, desktop updates, and packaging.

Electron’s main process handles plugin installation and updates. Each plugin declares its entry points in `plugin.json`. Plugin code can run in the main process, in a mail window or in a background worker. [Architecture guide](docs/modding-architecture.md) · [Repository layout](docs/filesystem.md)

### Plugin development

Plugin updates ship independently of the desktop app. [BetterTuta-Plugins](https://github.com/kiwinux/BetterTuta-Plugins) contains the catalog and source code for each package.

To test a local plugin, choose **Install local plugin** and select its `plugin.json`. [Plugin development guide](docs/plugin-development.md) · [Runtime API](docs/plugin-api.md)

## Documentation

[All guides](docs/README.md) · [Plugin gallery](https://github.com/kiwinux/BetterTuta-Plugins#plugin-gallery) · [Contributing](CONTRIBUTING.md) · [Report a vulnerability](SECURITY.md)
