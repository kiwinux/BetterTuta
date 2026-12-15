# BetterTuta plugin API

[Entry points](#entry-points) · [Modules](#module-registry) · [Patches](#function-patches) · [Settings](#settings) · [Panels](#custom-settings-panels) · [Messages](#messages) · [Resources](#resource-scope) · [Logging](#logging) · [Transforms](#source-transforms)

## Entry points

The default export of a runtime entry module must be an object or a class with a zero-argument constructor. The host creates a separate instance for each enabled context. The examples below are excerpts unless marked as complete files. For two complete examples see [Your first plugin](plugin-development.md#your-first-plugin).

| Member | Contract |
| --- | --- |
| `start(api)` | Required. Initialize synchronously or return a promise. Rejection reports a runtime error and starts cleanup. |
| `stop()` | Optional. Return a promise if shutdown needs to finish asynchronously. The scope signal has already been aborted. |
| `messages[method](value, api)` | Optional handler, called with the plugin instance as `this`. Return a serializable value or a promise for one. |
| `getSettingsPanel(api)` | Optional renderer method. Return a DOM node or a promise for a node. |

`api.id` is the plugin ID. `api.area` is `renderer`, `worker` or `main`. `api.context` identifies the local runtime. Use the IDs returned by `await api.contexts()` for routing. A style entry is CSS and a transform entry uses [a separate contract](#source-transforms).

## Module registry

| Call | Result |
| --- | --- |
| `api.modules.catalog()` | Promise for an object keyed by original module path. Each entry includes `files` and `symbols` arrays. The index can include unloaded modules and other areas. |
| `api.modules.get(path)` | Live bindings of a loaded module in this context. Throws if the module has not loaded. |
| `api.modules.find(predicate)` | Array of `[path, bindings]` pairs. The predicate receives `(bindings, path)` and runs only on loaded modules. |
| `api.modules.on(path, callback)` | Disposer function. The callback receives bindings immediately if already loaded and on subsequent registrations. |
| `api.modules.wait(path)` | Promise for the loaded bindings. Rejects if the plugin stops while waiting. |

```js
const catalog = await api.modules.catalog()
const paths = Object.keys(catalog).filter(path => path.endsWith("/MailEditor.ts"))
api.log.info(paths)
```

Paths are case-sensitive and use forward slashes. Keep the bindings object when you need the latest value. Destructuring a property captures its value at that moment. A mutable declaration may expose a setter. Prefer patching functions when you need reversible behavior.

## Function patches

Each registration returns a function that removes that patch. Stopping the plugin removes the remaining registrations. A target is an instrumented function reference or a symbol ID such as `src/platform-kit/utils/ArrayUtils.ts#last`. For methods use `Class.prototype.method` or `Class.staticMethod` after the `#`. Verify symbol IDs in the catalog before relying on them.

| Registration | Callback behavior |
| --- | --- |
| `api.patch.before(target, callback)` | `callback(receiver, args)` runs before dispatch. Mutate `args` to change the arguments. The return value is ignored. |
| `api.patch.instead(target, callback)` | `callback(receiver, args, next)` returns the replacement result. Call `next(args)` to delegate to the next patch or original implementation. |
| `api.patch.after(target, callback)` | `callback(receiver, args, result)` receives the current return value. Returning `undefined` preserves it. Any other return value replaces it. |

This observer records one call and then removes itself. It keeps the result and the arguments private.

```js
const remove = api.patch.after("src/platform-kit/utils/ArrayUtils.ts#last", () => {
  remove()
  api.log.debug("Observed a call to last")
})
```

An invocation snapshots its list of patches. Owners are sorted by plugin ID and revision, with registration order preserved for ties. Before callbacks run first. The first instead callback is outermost. After callbacks run in order on a successful return. For an asynchronous function the result is the promise itself. Avoid changing a synchronous return into a promise. Calling `next` twice runs the remaining chain twice.

## Settings

| Call | Result |
| --- | --- |
| `api.settings.get()` | Current effective settings object, including valid defaults. Treat it as read-only. |
| `api.settings.set(key, value)` | Promise for the manager’s write operation. Pass a string key and a JSON-serializable value. Invalid declared field values reject the write. |
| `api.settings.subscribe(callback)` | Disposer. The callback receives the new effective settings object when it changes. Read initial values separately. |

```js
const apply = settings => api.log.debug("Enabled", settings.enabled === true)
apply(api.settings.get())
api.settings.subscribe(apply)
```

A saved field can remain at its previous effective value until a reload or restart. A schema editor only saves its declared fields. A plugin can store its own JSON preferences through `set`. Keep secrets out of these preferences because settings can be exported.

## Custom settings panels

Without a schema, an enabled renderer instance can supply a settings panel. The panel receives `api.document`, `api.window` and a panel-local `api.scope`. Its lifetime ends with the panel or its owner. Use the panel’s document to create elements.

```js
export default {
  start() {},
  getSettingsPanel(api) {
    const button = api.document.createElement("button")
    button.type = "button"
    button.textContent = "Record a diagnostic"
    api.scope.on(button, "click", () => api.log.info("Panel opened"))
    return button
  }
}
```

The host shares the owning window’s styles and palette. A custom panel owns its save and cancel behavior. If you register a settings subscription in a panel, also pass its disposer to the panel scope so closing the panel removes that subscription.

## Messages

`await api.contexts()` returns records with `id`, `area` and `entry`. The host chooses an exact context ID first. An area name prefers contexts belonging to the caller’s window, then considers the other available contexts. If the choice is ambiguous, select an explicit ID. IDs can change after navigation.

`api.call(areaOrContext, method, value)` returns a promise for the same plugin’s handler result. Pass a serializable payload. It rejects if the target is missing, blocked, stopped or lacks the named handler. Keep services in the appropriate area and pass the smallest useful payload.

**main.mjs**

```js
export default {
  start() {},
  messages: {
    describe(value, api) {
      return { id: api.id, area: api.area }
    }
  }
}
```

**renderer.js**

```js
export default {
  async start(api) {
    const result = await api.call("main", "describe", null)
    api.log.info(result.area)
  }
}
```

Declare both entries in the same package. A handler waits for the target’s `start` to complete. Avoid having two startup methods wait for each other. Stopping an instance can reject a pending call even if the underlying task still needs to finish.

## Resource scope

| Member | Result and cleanup |
| --- | --- |
| `api.scope.signal` | An `AbortSignal` aborted on shutdown. Pass it to operations that support cancellation. |
| `api.scope.assertActive()` | Throws after the scope has stopped. Use after an await before touching UI. |
| `api.scope.defer(cleanup)` | Registers a cleanup function and returns that function. Calling it yourself does not unregister it. Make it safe to repeat. |
| `api.scope.on(target, event, handler, options)` | Adds a DOM-style listener and returns a disposer. Supports listener options such as `once`. |
| `api.scope.interval(callback, ms)` | Schedules repeated calls and returns a cancellation function. |
| `api.scope.timeout(callback, ms)` | Schedules one call and returns a cancellation function. |
| `api.scope.mount(parent, node)` | Appends and returns the node. Removes it on cleanup. |
| `api.scope.style(css)` | Adds and returns a style element. Removes it on cleanup. |

DOM helpers require a document. Use them in a renderer or panel. Cleanup callbacks are scheduled in reverse registration order and awaited together. Combine dependent steps into one callback. The runtime bounds both `stop()` and scope cleanup to five seconds each. It cannot interrupt synchronous JavaScript that blocks its own thread.

## Logging

`api.log.debug(...values)`, `log`, `info`, `warn` and `error` write labeled entries and return no value. The same five console methods in package modules are captured during evaluation and later callbacks. The log formatter limits message length and can omit older output under load.

```js
api.log.info("Started", api.id, api.area)
```

Avoid logging message bodies, addresses, tokens or key material. The user can [persist plain-text logs](user-guide.md#inspect-plugin-logs).

## Source transforms

The default export of a transform module is an array of `{ module, transform }` records. Each callback receives an object with the following fields.

| Field | Meaning |
| --- | --- |
| `module` | Original target path from the rule |
| `source` | Current JavaScript text of the compiled chunk |
| `ast` | Acorn module AST for that text |
| `walk` | Traversal helpers from `acorn-walk` |
| `edit` | A MagicString editor using the current source offsets |
| `find(symbol)` | Finds one instrumented declaration or expression within the target module. Throws on zero or multiple matches. |

This diagnostic transform checks for a symbol without changing its implementation.

```js
export default [{
  module: "src/platform-kit/utils/ArrayUtils.ts",
  transform({ find }) {
    find("last")
  }
}]
```

Edit nodes with `edit` or return an entire replacement string. A returned string takes precedence. Transformations must be synchronous, and the host reparses the result after each rule. The chunk can contain other modules. Restrict edits to the node you identified. See [source generations](modding-architecture.md#source-generations) before changing code that has already loaded.

[Documentation index](README.md) · [Plugin development guide](plugin-development.md) · [Runtime implementation](../src/runtime/PluginRuntime.js)
