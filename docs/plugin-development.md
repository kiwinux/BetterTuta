# Writing a BetterTuta plugin

[First plugin](#your-first-plugin) · [Packages](#plugin-packages) · [Settings](#settings-and-localization) · [Access](#permissions-and-privacy) · [Compatibility](#version-compatibility) · [Debugging](#test-and-debug) · [Examples](#learn-from-existing-plugins)

## Your first plugin

Start with a renderer plugin that writes a line when a mail window starts it. This lets you check the entire installation and activation flow without opening any messages. Use a separate [development profile](build.md#run-an-isolated-profile).

Save the following as `window-greeting.js`.

```js
export const manifest = {
  id: "window-greeting",
  name: "Window Greeting",
  version: "1.0.0",
  summary: "Log a greeting when this plugin starts in a mail window.",
  privacy: "none"
}

export default {
  start(api) {
    api.log.info("Hello from", api.area)
    api.scope.defer(() => api.log.info("Window Greeting stopped"))
  }
}
```

1. Open **Settings → BetterTuta → Install local plugin** and select the file.
2. Open **Menu → View plugin logs**. Return to **Installed plugins → Disabled** and enable **Window Greeting**.
3. Filter the console by `window-greeting`. Look for `Hello from renderer`. Open a second mail window to see a separate instance.
4. Disable the plugin to run its cleanup. Remove it when finished.

The sample has no declared Tuta versions, so the manager can show a mismatch warning. See [version compatibility](#version-compatibility) before distributing it.

A single file must export a literal `manifest`. The installer reads the declaration without executing it. Computed values, function calls and spread properties cannot supply metadata. Set `area` to `main`, `renderer` or `worker`. The default is `renderer`. Only the selected script is copied. Use a directory package for relative imports, styles or images.

## Plugin packages

For a configurable version, put the next two files in a new folder named `window-greeting`. Remove the single-file example first if it is still installed. Both examples use the same ID.

**plugin.json**

```json
{
  "id": "window-greeting",
  "name": "Window Greeting",
  "version": "1.1.0",
  "category": "utilities",
  "summary": { "en": "Write a custom greeting to the plugin console." },
  "entries": { "renderer": "renderer.js" },
  "permissions": ["pluginSettings.preference.read"],
  "permissionReasons": {
    "pluginSettings.preference.read": { "en": "Read your greeting when a window opens." }
  },
  "privacy": "none",
  "settingsSchema": [{
    "id": "general",
    "label": { "en": "General" },
    "fields": [{
      "key": "greeting",
      "label": { "en": "Greeting" },
      "type": "text",
      "default": "Hello",
      "apply": "live"
    }]
  }]
}
```

**renderer.js**

```js
export default {
  start(api) {
    const greet = settings => api.log.info(settings.greeting)
    greet(api.settings.get())
    api.settings.subscribe(greet)
  }
}
```

Install the package by selecting its `plugin.json`. Enable it, open the gear, edit **Greeting** and save. The console should show the new value without a restart. Use sample text because logs can be saved to disk.

### Manifest reference

| Field | Meaning |
| --- | --- |
| `id` | Required stable identifier. Start with a lowercase ASCII letter, then use lowercase letters, digits or hyphens. Maximum 64 characters. The catalog directory must match it. |
| `name` | Required nonempty plain string. `displayName` can supply a localized title. |
| `entries` | Required nonempty object in a directory package. Map each execution area to one relative file. |
| `version` | Use a numeric version such as `1.2.0` and increase it for each catalog release. |
| `author`, `profile`, `source` | Author name, HTTPS GitHub profile URL and HTTPS project URL. |
| `category`, `categoryLabel` | Stable filter ID and optional localized label. |
| `summary`, `description`, `features` | Short catalog text, Markdown details and an array of feature descriptions. |
| `icon`, `images` | Package-relative icon and an array of objects with `src` and optional localized `caption`. Use PNG, JPEG, GIF, WebP or ICO. |
| `created`, `updated`, `releases` | Dates use `YYYY-MM-DD`. Each release record has `version`, `date` and localized Markdown `notes`. |
| `permissions`, `permissionReasons`, `privacy` | Declare the operations and data handling described [below](#permissions-and-privacy). |
| `compatible`, `strictCompatibility` | Supported Tuta versions and the initial mismatch policy. |
| `settingsSchema`, `apply` | Available settings and when plugin changes take effect. |
| `deprecated`, `securityAdvisory` | A deprecation flag is informational. An advisory has a localized `reason` and optional HTTPS `url` and blocks the affected package. |

Use regular files within the package directory. Use forward slashes in paths and include extensions in relative imports. Keep build output, local configuration and secrets out of the package. The installer copies the directory contents, and GitHub downloads include the entire plugin tree. The [manifest validator](../src/main/PluginStore.js) and [metadata rules](../src/main/pluginMetadata.js) define the supported fields.

## Choose an execution area

| Entry | Use it for | Lifetime |
| --- | --- | --- |
| `renderer` | Views, controls, theme changes and custom panels | One instance per mail window |
| `worker` | Logic running in a Tuta module worker | One instance per connected worker |
| `main` | Desktop integration and local services | Electron main process |
| `style` | A CSS file scoped by your selectors | Injected in each renderer while active |
| `transform` | Synchronous edits to compiled modules | Applied before the affected module is evaluated |

Start with the narrowest area that can do the job. To combine a toolbar with a desktop service, use renderer and main entries with [named messages](plugin-api.md#messages). Send only the values the function needs.

## Lifecycle

The host imports each enabled entry and calls `start(api)` on its default object or class instance. Keep initialization in `start`, particularly work that must stop when the user disables the plugin. Main modules may be evaluated early during startup. Code at module scope can run before BetterTuta creates the plugin instance.

Use `api.scope` for listeners, timers and nodes. Register other cleanup at the point you acquire the resource. After awaiting work, check `api.scope.signal.aborted` or call `api.scope.assertActive()` before adding more effects. Use `stop()` for any remaining teardown.

The default `apply` value is `live`. Choose `reload` when a window and its workers must be recreated, or `restart` for process startup requirements. BetterTuta requires a restart when an update replaces native libraries. See [when changes take effect](modding-architecture.md#when-changes-take-effect).

## Discover and patch a module

Use `await api.modules.catalog()` to find original source paths and registered symbols. Use `api.modules.wait(path)` when a feature loads lazily. A catalog entry alone does not load a feature. For a mail editor target, open the composer during testing.

Use a function patch when you can intercept a reachable call. Preserve the receiver, argument order and return type. Use a source transform only when the change must happen before evaluation. Recheck target paths and symbols when the Tuta base changes. The [API reference](plugin-api.md#function-patches) shows both approaches.

## Settings and localization

A schema contains one or more categories. Each needs a unique `id`, a localized `label` and a nonempty `fields` array. Field keys must be unique across the entire schema.

| Type | Default and saved values |
| --- | --- |
| `boolean` | `true` or `false` |
| `text` | A string |
| `number` | A finite number |
| `select` | A string matching one of the unique `choices[].value` entries. Each choice also needs a localized `label`. |

Use a field’s `apply` to defer only that preference. A category can preview a choice with `preview.field` and `preview.images`. Each image maps a valid `value` to an image `src` already listed in the manifest. A preview can change before saving.

Use [a custom settings panel](plugin-api.md#custom-settings-panels) for a richer workflow. If a schema is present, the standard settings editor takes precedence.

Localize metadata directly in the field as a language-tag map with an `en` fallback. The display lookup tries the full tag, then successively shorter tags, then English. Keep `id`, `name`, version strings and setting keys stable. Keep runtime labels in the plugin’s own locale resources. For Tuta’s display language use `lang.code` from `src/ui/utils/LanguageViewModel.ts`. For dates and numbers use `lang.languageTag`. Both German choices share the formatting tag `de`. In localized metadata use `de` for general German and `de-x-sie` for formal German. Other examples include `pt-BR`, `pt-PT`, `sr-Cyrl` and `zh-Hant`. See [Mail Text Editor Plus](https://github.com/kiwinux/BetterTuta-Plugins/tree/main/plugins/mail-text-editor-plus/src/i18n).

## Permissions and privacy

### Explain each permission

Choose IDs from the [permission list](../src/renderer/pluginPermissions.js). For each ID in `permissions`, add a matching entry to `permissionReasons` explaining when and why the plugin needs access. These declarations help users review [what a plugin can access](security.md#what-a-plugin-can-access). They do not restrict the code at runtime.

This excerpt from OpenPGP’s `plugin.json` shows one permission and its English explanation.

```json
{
  "permissions": ["mail.body.read"],
  "permissionReasons": {
    "mail.body.read": {
      "en": "Read the draft body to encrypt it and recognize incoming OpenPGP messages."
    }
  }
}
```

[![OpenPGP permissions in the plugin manager. Under Mail, the Message bodies · Read row explains why OpenPGP reads drafts and incoming messages.](../screenshots/openpgp-permissions.png)](../screenshots/openpgp-permissions.png)

Under **Mail**, the plugin manager displays `mail.body.read` as **Message bodies · Read**. The sentence below that row comes from `permissionReasons` in the user’s display language.

### Describe data collection

The **Privacy practices** section explains what data the developer collects. OpenPGP declares `"privacy": "none"`, so the plugin manager shows **Data not collected**. A plugin can read a message locally without collecting its contents.

Omit `privacy` if there is no disclosure. If the plugin collects data, use `linked` for data tied to a user’s identity and `unlinked` for data that cannot be tied to their identity. You can use both groups. Each group needs at least one purpose and each purpose needs at least one item. You can localize `purpose`, `name` and `description`.

For example, a plugin that syncs preferences across devices might collect an account identifier. The plugin manager lists **Account identifier** under **Data linked to you** with the `PersonOutline` icon. Select **View details** to see the purpose, **Sync preferences**, and the explanation.

```json
{
  "privacy": {
    "linked": [{
      "purpose": "Sync preferences",
      "items": [{
        "name": "Account identifier",
        "description": "Used to match preferences across devices when you enable sync.",
        "icon": "PersonOutline"
      }]
    }]
  }
}
```

## Version compatibility

Use the **Current Tuta version** in the manager. A list can combine exact versions and inclusive ranges.

```json
{
  "compatible": ["371.261123.0", { "min": "376.261210.0", "max": "376.261210.1" }],
  "strictCompatibility": true
}
```

This example illustrates the syntax. Only claim versions you have checked. A range can have a single bound. Bounds compare numeric components, padding missing components with zero. Exact entries compare the normalized strings after removal of an optional leading `v`.

An absent or empty list declares no matches. The default mismatch policy is **Ignore and use** unless `strictCompatibility` is true. Users can override it per plugin. Strict checking allows initial installation but blocks execution on a mismatch. An automatic update can re-enable a plugin that BetterTuta disabled because of a version mismatch. A user’s later manual choice takes precedence.

## Test and debug

1. Use a temporary profile with a local catalog and a separate installation folder. See [launch options](build.md#run-an-isolated-profile).
2. Install, enable, exercise the feature, disable and re-enable it. Check a second window for duplicate handlers or missing UI.
3. Inspect **Menu → View plugin logs**. Filter by ID, fix the first error and reload the installed plugin.
4. Test invalid input, a changed setting, a newer package, reload, restart and removal. Include a version outside your declared range.
5. Check keyboard access, long translated labels, both themes and reduced motion wherever relevant.

## Learn from existing plugins

| Implementation | What to look for |
| --- | --- |
| [Harbor Dusk](https://github.com/kiwinux/BetterTuta-Plugins/tree/main/plugins/harbor-dusk) | How main and renderer hooks register a theme and restore the prior selection behavior |
| [Screen Transitions](https://github.com/kiwinux/BetterTuta-Plugins/blob/main/plugins/screen-transitions/renderer.js) | Selecting UI targets and respecting reduced motion |
| [Mail Text Editor Plus](https://github.com/kiwinux/BetterTuta-Plugins/tree/main/plugins/mail-text-editor-plus) | Renderer controls and a worker patch for the send format |
| [OpenPGP](https://github.com/kiwinux/BetterTuta-Plugins/tree/main/plugins/openpgp) | A custom panel, cross-context requests and a local GnuPG service |

When ready to share a plugin, follow [the submission guide](https://github.com/kiwinux/BetterTuta-Plugins/blob/main/CONTRIBUTING.md).

[Documentation index](README.md) · [Plugin API](plugin-api.md)
