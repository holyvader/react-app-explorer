/**
 * Errors that no error boundary sees (an event handler, a promise nobody awaited): said in a notice
 * (the store's `notify`), once per message a while, instead of only in the console. Aborted requests
 * and the browser's ResizeObserver chatter aren't errors anyone needs to hear about.
 */
const QUIET = /ResizeObserver loop|AbortError|The user aborted|signal is aborted/i;
const REPEAT_MS = 10_000;

export function watchUncaughtErrors(notify: (message: string) => void): void {
  const said = new Map<string, number>();
  const tell = (reason: unknown) => {
    const e = reason instanceof Error ? reason : undefined;
    const text = e ? `${e.name}: ${e.message}` : typeof reason === "string" ? reason : undefined;
    if (!text || QUIET.test(text) || e?.name === "AbortError") return;
    const now = Date.now();
    if (now - (said.get(text) ?? 0) < REPEAT_MS) return;
    said.set(text, now);
    notify(`Something went wrong: ${text.length > 160 ? `${text.slice(0, 157)}…` : text} (details in the developer console)`);
  };
  window.addEventListener("error", (ev) => {
    // a resource that failed to load (an image…) has no error object: not ours to report
    if (ev.error !== undefined || ev.message) tell(ev.error ?? ev.message);
  });
  window.addEventListener("unhandledrejection", (ev) => tell(ev.reason));
}
