import { ModuleRegistry } from "./ModuleRegistry.js"
export const registry = globalThis.__betterTutaRegistry ??= new ModuleRegistry()
