// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Development only: reload the page when a file of the extension changes.
//
// Active when the page is served by dev/dev_server.py, or when this is an unpacked copy of the
// extension (no update_url in the manifest) and the dev server is running. A store-installed
// copy never polls. If the dev server is not running, one failed request and it stops.

const DEV_SERVER = "http://127.0.0.1:8780"; // the dev server's default port (8765 is the Command Center dashboard's)

// The decision, pure: the URL to poll, or null for "do not poll". A page served over http(s) from
// 127.0.0.1 or localhost is served by the dev server on any port (relative URL). An unpacked copy
// of the extension polls the default address. A store-installed copy never polls.
export function liveReloadTarget({ protocol, hostname, unpacked }) {
  const servedByDevServer = /^https?:$/.test(protocol || "") && (hostname === "127.0.0.1" || hostname === "localhost");
  if (servedByDevServer) return "/__version";
  if (unpacked) return `${DEV_SERVER}/__version`;
  return null;
}

export async function startLiveReload() {
  const unpacked = typeof chrome !== "undefined" && chrome.runtime?.getManifest && !("update_url" in chrome.runtime.getManifest());
  const url = liveReloadTarget({ protocol: location.protocol, hostname: location.hostname, unpacked });
  if (!url) return;
  const version = async () => (await (await fetch(url, { cache: "no-store" })).json()).v;
  let first;
  try { first = await version(); } catch { return; } // no dev server: stay quiet
  setInterval(async () => {
    try { if ((await version()) !== first) location.reload(); } catch { /* server stopped */ }
  }, 1500);
}
