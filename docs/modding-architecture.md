# BetterTuta plugin architecture

BetterTuta loads JavaScript plugins in Tuta Desktop's main process, renderers and workers. Each plugin declares where it runs and selects the modules it uses. BetterTuta manages plugin settings, cross-context calls and cleanup.

[Write a plugin](plugin-development.md) · [Runtime API](plugin-api.md) · [Source tree](filesystem.md)

## Build and execution contexts

The build script checks out the pinned Tuta revision in the build workspace, applies the integration patches and adds BetterTuta’s code. It records the original module IDs so plugins can find and patch functions at runtime. The existing Tuta build pipeline produces the application package.

```mermaid
flowchart LR
    U["Pinned Tuta source"] --> P["Build preparation"]
    B["BetterTuta source and patches"] --> P
    P --> W["build/tuta"]
    W --> I["Module instrumentation"]
    I --> T["Tuta build pipeline"]
    T --> O["Desktop package and runtime assets"]
```

The package contains Tuta, BetterTuta entry points, and a generated module index. Its application entry point starts the BetterTuta main bootstrap before loading the Tuta desktop main module. Renderer and worker bootstraps prepare their own runtimes before the corresponding Tuta code runs.

The [main bootstrap](../src/main/bootstrap.js) preloads enabled main entries before importing Tuta’s `DesktopBootstrap.js`. Tuta calls `startMain()` after acquiring its single-instance lock. Keep plugin-owned services in `start(api)` so a second launch does not start another copy.

Module workers start at the original worker pathname. The asset handler serves the BetterTuta bootstrap when the worker URL carries the `bt-worker=1` marker. After connecting to the renderer, the bootstrap imports the same entry with that marker removed. Relative requests for WebAssembly and other worker resources resolve against the upstream directory.

```mermaid
flowchart TD
    EXE["Desktop executable"] --> BOOT["BetterTuta Main Bootstrap"]
    PROFILE["Plugin files, settings and state"] <--> STORE

    subgraph MAIN["Electron Main Process"]
        BOOT --> MANAGER["Plugin Manager"]
        MANAGER <--> STORE["Plugin Store"]
        MANAGER <--> IPC["Plugin IPC"]
        BOOT --> MR["Main Runtime<br/>Registry, Patcher and Loader"]
        MANAGER --> MR
        MR --> TM["Tuta Desktop Main"]
        TM --> WINDOW["BrowserWindow"]
    end

    subgraph RENDERER["Each Renderer"]
        WINDOW --> PRELOAD["Preload IPC Bridge"]
        PRELOAD --> RB["Renderer Bootstrap"]
        RB --> RR["Renderer Runtime<br/>Registry, Patcher and Loader"]
        RR --> UI["Tuta UI and client models"]
        UI --> SETTINGS["BetterTuta Settings"]
    end

    subgraph WORKER["Each Tuta Worker"]
        UI --> WB["Worker Bootstrap"]
        WB --> WR["Worker Runtime<br/>Registry, Patcher and Loader"]
        WR --> LOGIC["Tuta worker logic"]
    end

    IPC <--> PRELOAD
    PRELOAD <--> RR
    RR <-->|Messages| WR
    SETTINGS -->|Install, configure and toggle| RR
```

Each runtime operates on the real objects and functions in its own execution environment. Cross-process requests use IPC or worker messages. Electron provides the Node.js execution environment for the main process. The core infrastructure manages loading, lifecycle, persistence, and communication independently of optional feature plugins. Preload executes in the renderer's isolated context and connects its runtime to main-process IPC.

Plugins select the Tuta modules and UI they modify and own any dependencies or services their implementation needs. A plugin-owned service may execute in the plugin context or in a separate helper process.

| Component | Responsibility |
| --- | --- |
| Plugin Manager | Installation, enabled state, file watching, serialized reloads, and coordination across windows and workers. |
| Plugin Store | Persist plugin files, settings, and enabled state under the desktop profile. |
| Plugin IPC | Carry runtime control and plugin-defined requests between execution contexts through their communication bridges. |
| Module Registry | Lookup by original module path and symbol, lazy-module discovery, and access to actual execution targets. |
| Function Patcher | Plugin-owned before, after, and instead patches, deterministic ordering, and individual removal. |
| Source Transformer | AST edits before module evaluation, preserving lexical context and dependencies. |
| Resource Scope | Track registered patches, UI, styles, listeners, timers, subscriptions, and services for cleanup. |
| Plugin API | Shared primitives for module access, UI and styles, settings, resource registration, and communication between execution environments. |

## Patches and lifecycle

The module registry exposes live bindings. Instrumented functions have a stable dispatch reference so existing callers can use patches installed later. An after callback receives the return value, including the Promise from an asynchronous function. Removing a plugin's patches preserves those owned by other plugins.

```mermaid
flowchart LR
    C["Tuta function call"] --> B["Before callbacks"]
    B --> I{"Instead patch?"}
    I -->|Yes| P["Plugin implementation<br/>Optional next call"]
    I -->|No| O["Original implementation"]
    P --> A["After callbacks"]
    O --> A
    A --> R["Return value or Promise"]
```

## Source generations

The [build instrumentation](../scripts/instrument.mjs) maps original module identifiers to output files. Function patches change what an existing dispatch reference calls. A [source transform](plugin-api.md#source-transforms) changes the code that a context evaluates. Its cache key accounts for the upstream revision, module contents and active transformations. The runtime reports an error if it cannot find the target or apply a rule.

Each renderer and worker loads a versioned set of modules. Static and dynamic imports keep that version, even when an import first runs after the plugin changes. On reload the new window and workers load the next generation. The main process keeps its startup generation until restart. Node plugin modules use revision-tagged file URLs rooted at the installed package, so relative imports and resource paths still resolve.

The host rebuilds transformed code from the packaged original. When BetterTuta blocks a plugin version, it invalidates that version’s transformed files in older generations. Further loads use the original source. The manager prompts for a reload or restart to clear already evaluated code.

### When changes take effect

| Change | Application mechanism |
| --- | --- |
| UI, CSS, or reachable function patch | Apply or remove at runtime, affecting subsequent renders or calls. |
| Live plugin update | Validate the candidate package, wait for the runtimes to finish stopping the old version, replace the installed files, and start the new version if enabled and compatible. |
| Deferred plugin update | Keep the installed version active until the required reload or restart. Apply reload updates when a window reconnects after navigation and restart updates before plugins load on the next normal startup. |
| Source edits to an evaluated Tuta module | Reload the window and its workers to load the new module generation. Main-process edits require an application restart. |
| Startup-only Electron settings or loaded native dependencies | Restart the relevant service or application as required. |
| Host infrastructure, Electron, or native source changes | Build the affected application or native module. |

API registrations are associated with the plugin ID. Plugins use `stop()` or `api.scope.defer()` to release resources they create directly.

```mermaid
flowchart TD
    D["Installed and disabled"] --> E["Enable"]
    E --> L["Load entries"]
    L --> S["start(api)"]
    S --> A["Active"]
    A --> F["File changed"]
    F --> V{"New source valid?"}
    V -->|Yes| R["stop and cleanup"]
    R --> L
    V -->|No| ERROR["Report error<br/>Keep current valid instance"]
    ERROR --> A
    A --> OFF["Disable"]
    OFF --> CLEAN["stop and release owned resources"]
    CLEAN --> D
    D --> REMOVED["Remove plugin"]
```

Syntax validation precedes replacement. A plugin can wait for a lazy module while others start. Disabling the plugin aborts its scope and rejects pending managed calls. A failed start triggers cleanup and stays in the error state until an explicit reload or a new revision. Stop failures still trigger managed cleanup. A plugin must release any resources it creates outside its [resource scope](plugin-api.md#resource-scope).

## Storage and recovery

The manager stores plugin settings by ID in `state.json` and sends changes to active contexts. Each plugin defines its own settings fields. Settings from the installed list and the detail dialog open in a dedicated window. Opening the same plugin's settings again focuses its existing window.

A renderer plugin can return a DOM node from `getSettingsPanel(api)`. The active renderer instance supplies the panel, its Tuta modules and its plugin API. The host mounts the node in the settings document and shares the source window's theme and styles. Use `api.document` and `api.window` for panel-local DOM operations and register cleanup on `api.scope`. Closing the window disposes that panel scope. Disabling the plugin or closing its source window also closes the custom panel.

See [profile data](filesystem.md#profile-data) for storage paths. The store coordinates state writes through SQLite. If a different writer changed the underlying JSON, the user can reload it or apply only the pending edit to that newer state. [Safe mode](troubleshooting.md#the-app-will-not-start) skips plugins and preserves unreadable state.

If the installed and incoming versions have different reload or restart requirements, BetterTuta follows the stricter one. Packages containing native libraries wait for a restart. Source transforms also default to restart on update. A transform that requests a window reload can take effect on reload if all its known targets are in the web client. Before applying an update, the manager checks the staged content hash, the installed revision and the current compatibility policy. A successful swap clears the pending record and removes its files. Uninstalling the plugin or replacing the pending release also discards its staged files. Safe mode leaves pending updates for the next normal start.

## Plugin packages

The [package guide](plugin-development.md#plugin-packages) covers entry files, settings, version matching and declarations. See [plugin access](security.md#what-a-plugin-can-access) before installing or distributing a package.

## Runtime API

The [API reference](plugin-api.md) covers registry queries, patch order, the resource scope, settings panels, messaging and source transforms.

[Documentation index](README.md)
