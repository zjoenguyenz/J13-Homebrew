// J13PS Homebrew — HTTP adapter (copied from the branch app).
//
// Adapts the framework's @ps5-react/core Http surface to the http
// contract the branch resolver was written and stub-tested against:
// request(url, options) -> { status, ok, url, headers, text(), json() }.
// The framework's bounded Http already answers in exactly that shape
// (docs/NETWORKING.md): non-2xx resolves normally, headers are a frozen
// lowercase object exposing only the allowlist (content-type,
// content-length, content-disposition, content-range, location,
// hx-redirect, etag, retry-after) — every header the resolver reads is
// on it. Two transport facts are recorded, not smoothed over:
//   - maxBytes defaults to 1 MiB when a rung does not name one (the
//     framework's own default), so a rung never asks for an unbounded
//     body by accident.
//   - Range is a transport-owned header on this stack and cannot be set
//     through Http.request; the archive rung's range probe therefore
//     rides on whatever the transport does with it. UNVERIFIED on
//     device — the first device round convicts it (gate record).

export function createHttpAdapter(Http) {
  return {
    async request(url, options = {}) {
      const response = await Http.request(url, {
        method: options.method || "GET",
        headers: options.headers,
        body: options.body,
        maxBytes: options.maxBytes ?? 1024 * 1024,
        followRedirects: options.followRedirects,
        signal: options.signal,
      });
      return {
        status: response.status,
        ok: response.ok,
        url: response.url,
        headers: response.headers,
        text: () => response.text(),
        json: () => response.json(),
      };
    },
  };
}
