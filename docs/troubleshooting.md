# Troubleshooting BetterTuta

[Startup](#the-app-will-not-start) · [Catalog](#the-catalog-is-empty-or-unavailable) · [Plugin errors](#a-plugin-is-unavailable) · [Backups](#settings-were-skipped-during-import) · [Updates](#an-app-update-fails) · [Getting help](#report-a-problem)

## The app will not start

If the startup dialog appears, choose **Start in Safe Mode**. Otherwise quit all running instances, including the tray process, and start the executable with `--bettertuta-safe-mode`.

| Platform | Example |
| --- | --- |
| Windows PowerShell, in the application directory | `.\Tuta.exe --bettertuta-safe-mode` |
| macOS, if installed in your Applications folder | `open "$HOME/Applications/Tuta.app" --args --bettertuta-safe-mode` |
| Linux, using the name of your AppImage | `./BetterTuta-1.0.0-Linux-x86_64.AppImage --bettertuta-safe-mode` |

Adjust the path to match your installation. Safe mode disables plugins for this session. Pending plugin updates wait until you start the app normally.

1. If plugin management is available, disable the most recently enabled or updated plugin.
2. Quit the app and start it normally. Re-enable plugins one at a time to isolate the problem.
3. If the plugin manager reports that it can’t read [`state.json`](filesystem.md#profile-data), quit BetterTuta and back up the file. If you have a working copy, restore it. Keep your Tuta profile intact.

Use **Retry** for a temporary startup failure. **Exit** closes the app.

## The catalog is empty or unavailable

- Clear search and both filters. Open **Browse plugins**, then **Menu → Refresh plugin list**.
- Check the source beside the filter controls. **Local plugin folder** means the launch options selected a local directory. Quit the app and start it without a catalog override to return to the default GitHub source.
- The [default catalog](https://github.com/kiwinux/BetterTuta-Plugins) needs a published `catalog.json` and `blacklist.json`. A missing or inaccessible repository can return HTTP 404. GitHub rate limits and network failures can also interrupt requests.
- If a plugin changes between browsing and installation, refresh the list and review the new release. A failed block list refresh can prevent new installations.

## A plugin is unavailable

| What you see | Next step |
| --- | --- |
| Incompatible Tuta version | Compare **Current Tuta version** with the plugin’s supported versions. Prefer a compatible update. If you change the mismatch policy, switch the plugin on again. |
| Security blocked | Read the reason in the details. Install a newer allowed version when available. The mismatch setting cannot lift this block. |
| Runtime error | Open [the console](user-guide.md#inspect-plugin-logs), note the first error, and switch the plugin on again after addressing it. |
| Invalid package | Check the folder name, manifest, entry files and image paths. Reinstall a trusted, complete release. |
| No gear icon | The package may have no settings. A custom panel requires an enabled renderer plugin. |

**A theme is enabled but the colors have not changed.** Select the theme separately under **Settings → Appearance → Switch color theme**.

**An update is waiting.** Close the plugin’s settings window. Save your work and use the reload or restart action shown in the manager. A window reload cannot apply a restart-only change.

**Removal failed.** Close files or tools holding the plugin directory open, then try again. Check the installed list after a partial removal. The manager checks that the directory belongs to the plugin before deleting it.

## Settings were skipped during import

Install the corresponding packages first. A settings JSON file does not contain plugin code. Check that plugin IDs and field names still match. Invalid types or choices can prevent an import. If another process changed the state file, reopen the settings before retrying.

## An app update fails

1. Check which package you use. The Windows portable ZIP needs manual replacement. On macOS, run a copy installed outside the DMG. On Linux, launch the AppImage itself.
2. Check available space and write access to the containing folder. Keep the existing app until the replacement has been verified.
3. If a release changed or verification failed, stop the installation. [Verify the installer](security.md#verify-a-download) before trying again.
4. On macOS and Linux, if the updated app closes before it confirms startup, the updater tries to reopen the previous version. If the updater receives no confirmation within ten minutes, the previous version may remain in a `.bettertuta-update-*` folder next to the app. Keep that folder until you know the new version works.

## macOS asks for a Keychain password

Because BetterTuta uses an ad hoc signature, macOS may ask for permission to access saved credentials again after an update. Check that you initiated the update and that the native prompt names the expected app and **tutanota-desktop Safe Storage**. If you approve, enter the login keychain password in the macOS prompt, usually your Mac login password. Choose **Allow**. Never enter a mailbox password in a Keychain prompt. Cancel unexpected requests and verify the installed app.

## Report a problem

Include your operating system and CPU architecture. Copy the Tuta Desktop version and BetterTuta version from **Settings → BetterTuta**. If a plugin is involved, include its ID and version.

Describe what you expected and what happened. Try the same steps with plugins disabled. Use sample messages and remove identifying details from screenshots and logs. For a suspected security issue, use the [private reporting instructions](../SECURITY.md). For other issues, see [Contributing](../CONTRIBUTING.md).

[Documentation index](README.md) · [User guide](user-guide.md)
