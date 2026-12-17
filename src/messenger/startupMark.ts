// The moment the app's JavaScript starts, for the start-up time (diagnostics.ts). index.js imports this first, so
// it runs before the rest of the app is loaded.
const g = globalThis as {__durarBundleStart?: number};
if (typeof g.__durarBundleStart !== 'number') g.__durarBundleStart = Date.now();
export {};
