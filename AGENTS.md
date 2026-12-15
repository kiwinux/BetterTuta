# Working on BetterTuta

These instructions apply throughout the BetterTuta repository.

## Before editing

1. Run `git status -sb`. Preserve existing edits and keep the diff focused on the requested behavior.
2. Read the relevant [guide](docs/README.md) and follow the code from the user action to the component that owns the behavior. Check the [repository layout](docs/filesystem.md) and [plugin architecture](docs/modding-architecture.md) when a change crosses processes.
3. Decide where the change belongs. BetterTuta owns the loader, shared APIs, plugin manager, desktop integration and updater. Individual features, themes, settings schemas and Tuta module targets belong to [BetterTuta-Plugins](https://github.com/kiwinux/BetterTuta-Plugins). Keep plugin-specific branches out of the host.
4. If the requested behavior is unclear, check existing documentation, nearby code and commit history. Ask before choosing between incompatible behaviors or changing a public contract.

## Prepare and implement

- Follow the [build guide](docs/build.md#prepare-the-workspace). On a fresh checkout, run `node scripts/prepare.mjs --checkout-only`, select the Node version in `build/tuta/.nvmrc`, then run `npm ci`, `npm --prefix build/tuta ci` and `node scripts/prepare.mjs --apply-only` in that order.
- Keep BetterTuta code in `src/`. Make upstream integration changes in focused patches under `patches/` and register them in application order in `scripts/prepare.mjs`. The prepared `build/tuta/` tree is disposable. Reapply preparation after changing patches or bundled resources.
- When changing the Tuta revision in `upstream.lock.json`, check patch application, module paths, exported symbols and the UI or worker behavior the integration relies on. Keep the BetterTuta release version distinct from the Tuta version used for plugin compatibility.
- Trace which code runs in the Electron main process, each mail window and each worker. Preserve live module bindings, lazy loading and the [plugin API](docs/plugin-api.md). Keep resources tied to the instance that created them.
- Preserve existing manifests, saved settings and user choices across updates. Use the existing store for state changes so concurrent edits and recovery still work. Keep safe mode usable when a plugin fails.
- To change the bundled selection, pin a published plugin commit in [default-plugins.json](default-plugins.json). Confirm it can be fetched without a sibling checkout. Existing profiles must retain their choice to disable or remove a plugin.
- Validate IPC senders and inputs at the receiving process. Treat mail content as untrusted. Plugin permissions describe access and provide no isolation. For [desktop updates](docs/security.md#in-app-verification), preserve explicit download consent and verify the signed manifest, package URL, size and digest before installation.

## Interface and language

Start with the closest Tuta screen under `build/tuta/src/applications/` and its shared controls under `build/tuta/src/ui/`. Reuse existing components, icons, theme colors, spacing and typography. Preserve keyboard navigation, focus and reduced motion.

Define all BetterTuta UI text in `src/i18n/en.json`, including startup dialogs, errors and warnings. Use Tuta’s display language with English as the fallback. Keep keys and named placeholders consistent across every supported locale. Plugin metadata follows the [manifest format](docs/plugin-development.md#settings-and-localization).

Write identifiers, comments, documentation and examples in English. Use English sample data for mock-ups and screenshots. Keep personal data, credentials, private signing keys and generated builds out of commits.

## Verify and hand off

1. Start with the checks relevant to the change. Run `npm test` for runtime and bundle changes. For packaged Windows behavior, follow the Electron setup in the build guide and run `npm run test:app`. Reuse a current build when possible and batch related checks before rebuilding.
2. Use an [isolated profile](docs/build.md#run-an-isolated-profile). BetterTuta shares Tuta Desktop’s application ID and default profile. Explicit catalog or installation paths skip bundled plugin setup. Use only a fresh `--user-data-dir` to check the defaults.
3. For UI changes, check narrow layouts, long translations, themes, focus and keyboard controls. For documentation, verify links, examples and labels against the current app.
4. Follow [Contributing](CONTRIBUTING.md). Report the change, what you verified and what remains untested. Keep publishing separate from local verification.
