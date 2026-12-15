# Repository layout

## Published source

```text
BetterTuta/
├── .github/
│   ├── workflows/desktop.yml          Manual release from one version and commit
│   ├── workflows/readme-downloads.yml  Update download links after publication
│   └── actions/
│       ├── build-windows/action.yml   Windows x64 installer, ZIP and product tests
│       ├── build-unix/action.yml      Universal DMG or native AppImage
│       └── draft-release/
│           ├── action.yml             Artifact verification, manifest and provenance
│           └── draft.mjs              Release notes, uploads and retries
├── src/
│   ├── i18n/                         English defaults, locale files and lookup
│   ├── main/                         Electron desktop host
│   │   ├── startup.js, bootstrap.js
│   │   ├── PluginManager.js, PluginStore.js, PluginSettings.js
│   │   ├── GitHubCatalog.js, RepositoryCatalog.js, PluginCatalog.js
│   │   ├── ConsoleWindows.js, PluginLogStore.js, SettingsWindows.js
│   │   ├── AppUpdates.js, ReleasePackages.js, release-public-key.asc
│   │   └── UnixAppInstaller.js, update-helper.c
│   ├── renderer/                     Mail window, settings, plugin details and console
│   │   ├── bootstrap.js, preload.cjs, BetterTutaSettings.ts
│   │   ├── manager.js, pluginDetail.js, SettingsWindow.js
│   │   └── ConsoleWindow.js, ConsoleWindow.html, ConsoleWindow.css
│   ├── runtime/                      Plugin lifecycle, module hooks, logging and messaging
│   └── worker/bootstrap.js           Tuta worker integration
├── patches/                          Applied in the order listed in prepare.mjs
│   ├── bettertuta.patch
│   ├── plugin-manager-layout.patch, plugin-update-startup.patch
│   ├── plugin-settings-window.patch, plugin-console-errors.patch
│   ├── windows-packaging.patch, windows-notifications.patch
│   ├── app-updates.patch, desktop-versions.patch
│   └── macos-linux-packaging.patch, macos-update-notice.patch
├── scripts/
│   ├── prepare.mjs, instrument.mjs    Pinned checkout, patches, assets and module hooks
│   ├── windows-notifications.gypi
│   ├── readme-downloads.mjs          Check release assets and update the package table
│   ├── prepare-windows-release.ps1    Windows package checks
│   └── prepare-update-manifest.mjs    Per-package URLs, sizes and SHA-512
├── tests/                            Product tests for npm test and npm run test:app
├── assets/                           Light and dark README logos
├── screenshots/                      Images used by the README and user guide
├── docs/
│   ├── README.md                     Documentation index
│   ├── user-guide.md, troubleshooting.md, security.md
│   ├── plugin-development.md, plugin-api.md, modding-architecture.md
│   └── build.md, filesystem.md
├── AGENTS.md                         Instructions for coding agents
├── CONTRIBUTING.md, SECURITY.md       Contributions and private reporting
├── default-plugins.json              Pinned plugin commit and plugins enabled by default
├── upstream.lock.json                Pinned Tuta URL and commit
├── .gitattributes, .gitignore, .gitmodules
├── package.json, package-lock.json
└── README.md, LICENSE
```

The tree groups related files and lists the main entry points. See [plugin architecture](modding-architecture.md) for the execution model and [the API reference](plugin-api.md) for calls available to a plugin. The [BetterTuta-Plugins](https://github.com/kiwinux/BetterTuta-Plugins) repository supplies the initial packages and subsequent independent updates.

## Build workspace and release assets

`scripts/prepare.mjs` checks out the pinned Tuta revision in `build/tuta/`. It prepares the host, renderer, worker, translations, public verification key and platform helper in `build/tuta/resources/bettertuta/`. The plugin source cache lives in `build/plugins.git/`. Packaging includes `default-plugins.zip` and its selection in `revision.json` alongside the runtime. The original archive stays in the app after [first launch](user-guide.md#default-plugins).

Each platform build writes its packages to `build/tuta/artifacts/desktop/` using the following filenames.

```text
BetterTuta-<version>-Windows-x64.exe
BetterTuta-<version>-Windows-x64.zip
BetterTuta-<version>-macOS-universal.dmg
BetterTuta-<version>-Linux-x86_64.AppImage
BetterTuta-<version>-Linux-arm64.AppImage
```

The unpacked Windows app is available at `win-unpacked/Tuta.exe` in the same directory. See [Verify a download](security.md#verify-a-download) to check a desktop package before installing or extracting it.

## Profile data

BetterTuta stores installed plugins in the Tuta Desktop profile for the current OS user. To find a specific package, [open its folder from BetterTuta](user-guide.md#open-a-plugin-folder) or use the default path below.

| Platform | Installed plugins folder | Where to paste the path |
| --- | --- | --- |
| Windows | `%APPDATA%\tutanota-desktop\bettertuta\plugins` | File Explorer address bar |
| macOS | `~/Library/Application Support/tutanota-desktop/bettertuta/plugins` | Finder → Go → Go to Folder |
| Linux | `~/.config/tutanota-desktop/bettertuta/plugins` | File manager location bar |

On Linux, if `XDG_CONFIG_HOME` is set, the folder is `$XDG_CONFIG_HOME/tutanota-desktop/bettertuta/plugins`. These paths follow [Electron’s user data directory](https://www.electronjs.org/docs/latest/api/app#appgetpathname).

Each folder is named after the plugin ID. For example, the Mail Text Editor Plus manifest is `plugins/mail-text-editor-plus/plugin.json`. The manager stores settings and logs one level above `plugins`.

```text
<desktop profile>/bettertuta/
├── plugins/<id>/                Installed package and supporting files
├── pending-updates/             Packages waiting for a reload or restart
├── state.json                   First-run status, switches, settings and pending changes
├── state.lock.sqlite            Coordinates state writes between processes
├── log-settings.json            Whether to save future plugin logs to disk
└── logs/BetterTuta_YYYY-MM-DD.log
```

Logs are plain text. The date is the local day the app started. Turning off disk logging leaves earlier files in place. Use the [backup commands](user-guide.md#back-up-and-restore) to move plugin code and settings.

### Custom locations

- `--user-data-dir=<profile>` sets the desktop profile. The default plugin folder becomes `<profile>/bettertuta/plugins/`.
- `--bettertuta-installed-dir=<folder>` places packages directly in `<folder>/<id>/`. State and pending updates move to `<folder>/.bettertuta/`. Logs and `log-settings.json` stay in `<profile>/bettertuta/`.
- `--bettertuta-catalog` selects the source for **Browse plugins**. Repeat it for [multiple local folders](build.md#extensions). Changing the catalog leaves installed copies in place.

See [Run an isolated profile](build.md#run-an-isolated-profile) for a launch example.

[Documentation index](README.md) · [Build from source](build.md)
