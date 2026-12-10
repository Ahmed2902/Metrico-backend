/**
 * Redirects a desktop AI client may register with a private-use scheme (RFC 8252 section 7.1). Everything else must be HTTPS
 * or a loopback address, so a scheme another app could claim is never accepted: only the exact schemes and hosts below,
 * which are the ones the client's own app registers with the operating system (AHM-223, 10.2).
 *
 * Cursor sends `cursor://anysphere.cursor-mcp/oauth/...` (or `cursor://anysphere.cursor-retrieval/oauth/...` in earlier
 * builds) when it registers itself; newer builds use a `http://localhost` callback, which is already accepted. PKCE S256 still
 * binds the code to the client that started the flow.
 */
const NATIVE_APP_HOSTS: Readonly<Record<string, readonly string[]>> = {
  'cursor:': ['anysphere.cursor-mcp', 'anysphere.cursor-retrieval'],
};

export function isKnownNativeAppRedirect(url: URL): boolean {
  const hosts = NATIVE_APP_HOSTS[url.protocol];
  return Boolean(hosts && hosts.includes(url.hostname) && url.pathname.startsWith('/oauth/'));
}
