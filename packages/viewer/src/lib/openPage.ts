import { serverIsDesktop } from "./api.ts";

/** A pull / merge request's page: a new browser tab; in the desktop app, the default browser (the server opens it). */
export async function openRequestPage(url: string): Promise<void> {
  if (!serverIsDesktop) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  const res = await fetch("/api/open", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url }) });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `Couldn't open the page (${res.status})`);
}

/** A page of the app being previewed (a local dev server) in the default browser. */
export const openLocalPage = openRequestPage;
