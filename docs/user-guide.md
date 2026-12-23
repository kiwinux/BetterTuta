# BetterTuta user guide

[Install](#install-bettertuta) · [Language](#display-language) · [Default plugins](#default-plugins) · [Add a plugin](#try-a-plugin) · [Plugin folders](#open-a-plugin-folder) · [Settings](#change-plugin-settings) · [Updates](#update-the-app) · [Backups](#back-up-and-restore) · [Console](#inspect-plugin-logs) · [Recovery](troubleshooting.md)

## Install BetterTuta

BetterTuta is an unofficial Tuta Desktop client. It shares Tuta Desktop’s application ID and local profile. Quit Tuta Desktop completely, including its tray process, before installing or opening BetterTuta. The Windows installer can replace an existing Tuta Desktop installation. Keep a backup of any important local data and make sure you can sign back in.

Choose a package from the [download table](../README.md#getting-started). [Verify the download](security.md#verify-a-download) before opening it, especially if your operating system warns about the publisher.

| Platform | What to do |
| --- | --- |
| Windows x64 | Run the EXE and follow the installer. The portable ZIP can be extracted to a folder and run with `Tuta.exe`. Replace the portable files manually when upgrading. |
| macOS, Intel or Apple silicon | Open the Universal DMG. Copy the app to a writable location such as `~/Applications`, eject the image and open the installed copy. |
| Linux x64 or ARM64 | Choose the matching AppImage. Save it in a writable directory, allow execution in the file properties and launch it. The x64 filename uses `x86_64`. |

The login screen, the settings sidebar above **About**, and **Settings → BetterTuta** show two version numbers. **BetterTuta** identifies the package you installed. **Tuta** identifies the underlying desktop client. Plugins use the Tuta version to check compatibility.

## Display language

Choose your language in **Settings → Appearance**. BetterTuta follows Tuta’s display language for the plugin manager, update prompts, console and bundled plugins. Regional and formal language options follow the same selection. English is the fallback when a translation is unavailable.

Plugin names and technical identifiers can stay the same across languages. Independently installed plugins provide their own translations.

## Default plugins

BetterTuta installs the bundled plugins once per profile, the first time you open the app outside safe mode. This includes existing Tuta Desktop profiles that have never used BetterTuta. You can inspect the [package selection and source commit](../default-plugins.json) and the [plugin guides](https://github.com/kiwinux/BetterTuta-Plugins#plugin-gallery).

| Plugin | Initial state | What changes |
| --- | --- | --- |
| Mail Text Editor Plus | Enabled | Reads and edits drafts, adds formatting controls and applies your HTML or plain text choice when sending. |
| Screen Transitions | Enabled | Animates section and calendar changes while respecting reduced motion by default. |
| Apricot Paper, Copper Eclipse, Harbor Dusk, Iris Mist and Pine Glass | Enabled | Each theme appears under **Settings → Appearance → Switch color theme**. The current theme stays selected until you choose another. |
| OpenPGP | Disabled | To use it, [install GnuPG](https://github.com/kiwinux/BetterTuta-Plugins/blob/main/plugins/openpgp/README.md#before-you-start), review the permissions and enable the plugin. |

Review [what plugins can access](security.md#what-a-plugin-can-access) before using them with mail. Use **Settings → BetterTuta → Installed plugins** to manage any of these packages. App updates preserve your installed plugins and settings. If you remove a plugin, it stays removed until you reinstall it from the catalog.

The bundled plugins can be installed offline. BetterTuta skips versions on its security block list. The current block list and later plugin updates come from GitHub.

## Try a plugin

1. Open **Settings → BetterTuta → Browse plugins**. Check the repository shown next to the filters.
2. Search by name, ID, author or summary. Select a title to see the full description, supported Tuta versions, permissions and any privacy disclosure.
3. For a plugin you do not have, choose **Install**. Manually installed plugins start switched off.
4. Switch to **Installed plugins**, expand **Disabled** and turn the plugin on. Apply any requested reload or restart.
5. For a theme such as Harbor Dusk, also open **Settings → Appearance → Switch color theme** and select it.

[![The catalog with search, filters, repository link and install buttons](../screenshots/plugin-catalog.png)](../screenshots/plugin-catalog.png)

**Installed plugins** groups entries under **Enabled**, **Disabled** and **Unavailable**. Search expands matching groups. Clearing the filters restores the earlier layout. Open an unavailable plugin’s details to check for security or compatibility restrictions, an invalid package or a runtime error.

### Install from a file

Use **Install local plugin** to select a single JavaScript module or a package’s `plugin.json`. A package installation copies the containing directory, including supporting files. Keep the package in its own folder. Changes to your original download do not edit the installed copy.

For a ZIP, choose **Menu → Import plugins from ZIP**. A ZIP can replace packages with matching IDs. Only import code you trust. [How plugin access works](security.md#what-a-plugin-can-access)

### Open a plugin folder

1. Open **Settings → BetterTuta → Installed plugins**.
2. Select the plugin’s name to open its details. Expand **Disabled** or **Unavailable** first if needed.
3. Choose **Open folder**. The system file manager opens the installed copy, including `plugin.json`.

Go up one level to see all installed plugins. **Open folder** also works with a custom installation directory. For direct access, see [Windows, macOS and Linux paths, settings and logs](filesystem.md#profile-data).

### Disable, reload or remove

Use the switch to stop a plugin while keeping its settings. Use the row’s options menu to reload its code or remove it. Removal deletes the installed package and its saved manager settings. Back up settings first if you may need them later. A plugin may also maintain separate files, such as an external keyring.

## Change plugin settings

Select the gear on the installed row or open settings from the detail dialog. Opening the same settings again focuses the existing window.

- **Standard settings** can preview a choice before you save it. Select **Save** to commit edits or **Cancel** to dismiss them. A field may take effect immediately, after a window reload or after an app restart.
- **Custom panels** are supplied by the active plugin. Enable the plugin first. Follow the controls in the panel to save changes. Keep its original mail window open while you work.

If a change conflicts with another window or process, **Reload latest state** discards the pending operation and loads the latest file. **Apply my change only** reapplies your edit to that newer state.

## Update plugins

In **Settings → BetterTuta**, choose **Update all** to refresh the catalog and update all eligible installed plugins, including disabled plugins and those hidden by filters. If a plugin’s settings are open, save your changes, close the settings window and choose **Update all** again.

To update just one plugin, choose **Menu → Refresh plugin list**, then select **Update** next to the plugin. For automatic updates, turn on **Menu → Automatically update plugins**. Automatic updates wait while that plugin’s settings window is open.

When a plugin updates, BetterTuta keeps its settings and remembers whether it was enabled. A live update stops the old code before replacing it. If you see **Reload app** or **Restart app**, the installed version remains available until that action takes effect. Save drafts before reloading.

Under **When the Tuta version does not match**, **Ignore and use** permits a version mismatch. **Block execution** requires a declared match. The default is set by the plugin author. Neither option allows a [blocked plugin version](security.md#blocked-plugin-versions) to run.

## Update the app

Desktop update checks and automatic plugin updates are separate settings. With desktop checks enabled, BetterTuta checks its signed release manifest at startup and periodically. You can also check from **Settings → Desktop**.

- **Postpone** closes the notification. Return to desktop settings when you are ready.
- **Download & Install** checks the release again and starts a full download. The dialog shows downloaded and total megabytes. Use **Cancel** before installation starts, including during verification.
- Save your work before choosing to install. On Windows the app launches the installer and exits. On macOS and Linux a helper waits for the app to close, replaces the package and reopens it from the same location. The helper keeps the installed filename, even for a renamed AppImage.

On macOS a new ad hoc signature may trigger a prompt for **tutanota-desktop Safe Storage**. See [Keychain access](troubleshooting.md#macos-asks-for-a-keychain-password). For the portable Windows ZIP, quit the app and extract the new release to a clean folder. Run the EXE installer once to switch to in-app updates.

## Back up and restore

The two exports under **Menu** serve different purposes. Keep both if you want to move your setup.

| Export | Contents | Restore with |
| --- | --- | --- |
| **Export all plugins as ZIP** | Installed plugin files, including manifests and assets | **Import plugins from ZIP** |
| **Export all plugin settings** | Saved values keyed by plugin ID, including saved changes awaiting reload | **Import plugin settings** |

The ZIP groups files by plugin ID. The JSON uses the format `bettertuta-plugin-settings` and a `settings` map keyed by ID. Restore packages first, then settings. Check the applied and skipped counts. The importer merges recognized fields for installed plugins and skips absent plugins. Review each plugin before enabling it. These backups exclude each plugin’s enabled status, mail, accounts, credentials stored by the operating system and GnuPG keys.

## Inspect plugin logs

Choose **Menu → View plugin logs** or press **Ctrl+Shift+I** in a mail window or its plugin settings. Filter by source, severity or text. **Clear view** hides earlier entries for that mail window. Reopening its console shows only messages logged since you cleared it. Other windows and saved log files are unaffected.

**Save logs to disk** is off initially. Each profile remembers the setting. When enabled, new lines go to [a plain-text log](filesystem.md#profile-data) dated by the local day the app started. Turning it off keeps existing files. Redact mail, account data and paths before sharing excerpts.

The prompt runs JavaScript in the mail window. Only run code you understand. **Enter** evaluates, **Shift+Enter** adds a line and the arrow keys recall previous commands. Expanding a result shows its properties. **Run getter** executes the accessor and can have side effects. Console input and result history stay in memory.

[Documentation index](README.md) · [Troubleshooting](troubleshooting.md)
