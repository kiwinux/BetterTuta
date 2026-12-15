# Building BetterTuta from source

[Prepare](#prepare-the-workspace) · [Windows](#windows-installation-and-local-build) · [macOS and Linux](#macos-and-linux-builds) · [Isolated profile](#run-an-isolated-profile) · [Plugin options](#extensions)

This guide covers local builds and tests for Windows, macOS and Linux. For a prebuilt package, see [downloads](../README.md#getting-started) and the [installation guide](user-guide.md#install-bettertuta).

## Prepare the workspace

Start in a clean BetterTuta checkout with Git, Node.js 24 and npm available. The first step fetches the Tuta commit in `upstream.lock.json` and initializes its submodules.

```sh
node scripts/prepare.mjs --checkout-only
```

Use the Node.js version in `build/tuta/.nvmrc` for the remaining steps. Match the Rust version and components in `build/tuta/.github/shared/setup-rust/action.yml` and install Emscripten 3.1.59. Native dependencies also need Python and platform build tools.

| Platform | Additional tools and targets |
| --- | --- |
| Windows x64 | Visual Studio C++ tools and Windows SDK in an x64 developer shell, MSYS2 make and patch, NASM |
| macOS | Xcode command line tools and Rust targets `wasm32-unknown-unknown`, `x86_64-apple-darwin` and `aarch64-apple-darwin` |
| Linux | Native C/C++ toolchain, make, patch and the `wasm32-unknown-unknown` Rust target on a runner matching the desired architecture |

Install both dependency trees before applying the integration patches. The preparation script checks the pinned revision, applies the [patches](filesystem.md#published-source) and prepares the runtime resources.

```sh
npm ci
npm --prefix build/tuta ci
node scripts/prepare.mjs --apply-only
```

Run `npm test` from the repository root to check the runtime, bundle, catalog, settings and updater. Keep source changes in `src/`, `patches/` and `scripts/`. The build workspace can be recreated.

### Bundled plugins

On every platform, [default-plugins.json](../default-plugins.json) specifies the plugin repository, the exact commit to bundle and which plugins to enable by default. During `--apply-only`, Git fetches the pinned commit into `build/plugins.git/`. If you already have a local checkout of [BetterTuta-Plugins](https://github.com/kiwinux/BetterTuta-Plugins) in `../BetterTuta-plugins/`, the script fetches the commit from that checkout instead of GitHub. The build uses committed files only.

The script archives the selected package folders and checks their IDs, versions, entry files, block rules and compatibility with the pinned Tuta version. It records the selection in `revision.json` and writes `default-plugins.zip`. The runtime installs those packages [once per new plugin profile](user-guide.md#default-plugins). **Browse plugins** continues to use the live GitHub catalog.

## Windows installation and local build

In PowerShell, set a three-part build version such as `1.0.0`.

```powershell
$env:BETTERTUTA_VERSION = '1.0.0'
Set-Location -LiteralPath build/tuta
node --max-old-space-size=6144 desktop prod --custom-desktop-release --disable-minify
Set-Location -LiteralPath ../..
```

The output directory `build/tuta/artifacts/desktop/` contains the NSIS installer, portable ZIP and `win-unpacked/Tuta.exe`. For an unpacked development build, add `--unpacked` to the build command. The installer enables in-app updates. Portable installations require manual replacement.

With the Windows build available, run the packaged application tests from the repository root.

```powershell
node build/tuta/node_modules/electron/install.js
npm run test:app
```

## macOS and Linux builds

The macOS build produces a Universal DMG for Intel and Apple silicon. Linux builds produce one AppImage for the host architecture. On macOS, first install both targets for SQLCipher’s own pinned Rust toolchain.

```sh
(cd build/tuta/node_modules/@signalapp/sqlcipher && rustup toolchain install "$(cat rust-toolchain)" --profile minimal --target x86_64-apple-darwin,aarch64-apple-darwin)
```

Set `PACKAGE_ARCH` to `universal` on macOS. On Linux use `x64` or `arm64` to match the host. For example, on Linux x64 run the following from the repository root.

```sh
export BETTERTUTA_VERSION=1.0.0
export PACKAGE_ARCH=x64
cd build/tuta
node --max-old-space-size=6144 desktop prod --custom-desktop-release --disable-minify --architecture "$PACKAGE_ARCH"
cd ../..
```

The DMG or AppImage appears in `build/tuta/artifacts/desktop/`.

## Run an isolated profile

Use a fresh user data directory to keep test accounts and logs separate. Point the catalog at the root of a local [BetterTuta-Plugins](https://github.com/kiwinux/BetterTuta-Plugins) checkout. Choose another directory for installed copies. For example, with the two repositories side by side on Windows, run this in PowerShell from the BetterTuta root.

```powershell
$testRoot = Join-Path $env:TEMP ([guid]::NewGuid().ToString())
$catalog = (Resolve-Path -LiteralPath '../BetterTuta-plugins').Path
& './build/tuta/artifacts/desktop/win-unpacked/Tuta.exe' "--user-data-dir=$testRoot/profile" "--bettertuta-catalog=$catalog" "--bettertuta-installed-dir=$testRoot/installed"
```

The same arguments work on the application executable on macOS and Linux. Explicit catalog or installed-directory overrides skip first-run installation. To test the bundled defaults, start with just `--user-data-dir` pointing to a new profile. Quit the test instance before removing its temporary directory. The [profile layout](filesystem.md#profile-data) explains what each path controls.

## Extensions

Repeat `--bettertuta-catalog` to show packages from several local folders in **Browse plugins**. Each folder should contain one subfolder per plugin, with a matching `<plugin-id>/plugin.json`. This example runs from the Windows application directory.

```powershell
.\Tuta.exe --bettertuta-catalog="D:\Mail plugins" --bettertuta-catalog="D:\Themes" --bettertuta-catalog="D:\Tools"
```

Use **Menu → Refresh plugin list** to rescan all folders. Plugin IDs must be unique across folders. Duplicate IDs are marked unavailable until the conflict is resolved. The installation folder is set separately with `--bettertuta-installed-dir`.

A GitHub repository URL or a local repository with `catalog.json` and `blacklist.json` must be used as the only catalog. Omit the override to use the default GitHub catalog in a release build. For recovery use `--bettertuta-safe-mode`. See [managing plugins](user-guide.md#try-a-plugin) and [writing a plugin](plugin-development.md).

## License

BetterTuta is distributed under the [GNU General Public License v3](../LICENSE). Upstream copyright notices and third-party licenses apply to their respective files.

[Documentation index](README.md)
