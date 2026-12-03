/**
 * The observer container's image: Chromium on Xvfb, x11vnc, websockify with noVNC, and the CDP relay
 * that checks a bearer token before it forwards anything to Chromium's DevTools port. Built with no
 * context from {@link SANDBOX_BROWSER_DOCKERFILE}, on a base pinned by digest.
 *
 * @public
 */

import { createHash } from 'node:crypto'

/** The base image of the observer image: Debian trixie slim, pinned by digest. */
export const SANDBOX_BROWSER_BASE_IMAGE =
  'debian:trixie-slim@sha256:a29215f6a35e51e22adffa17f89e9d2ef06214e64a2bad10d765c46aea49f11f'

/** The container port websockify serves noVNC and the RFB WebSocket on. */
export const SANDBOX_BROWSER_NOVNC_PORT = 6080

/** The container port of the authenticated CDP relay in front of Chromium's DevTools port. */
export const SANDBOX_BROWSER_CDP_PORT = 9222

/** The label every observer container carries, so a product can list and remove its own. */
export const SANDBOX_BROWSER_LABEL = 'loopzero.browser-observer'

// The CDP relay, after OpenClaw's sandbox browser relay: one header block read within five seconds
// and 64 KiB, a constant-time compare of the Authorization header, then raw bytes both ways. The
// token is read from a file the observer writes over `docker exec` stdin, and the file is removed.
const CDP_RELAY = String.raw`import hmac, os, select, socket, socketserver, sys, time

TOKEN_FILE = "/run/observer/cdp-token"
with open(TOKEN_FILE, encoding="ascii") as handle:
    TOKEN = handle.read().strip()
os.remove(TOKEN_FILE)
if not TOKEN:
    sys.exit("loopzero-cdp-relay: the CDP token file was empty")
EXPECTED = ("Bearer " + TOKEN).encode("ascii")
LISTEN_PORT = int(sys.argv[1])
UPSTREAM_PORT = int(sys.argv[2])
MAX_HEADER_BYTES = 65536
HEADER_SECONDS = 5.0


def read_headers(conn):
    data = b""
    deadline = time.monotonic() + HEADER_SECONDS
    while b"\r\n\r\n" not in data:
        remaining = deadline - time.monotonic()
        if remaining <= 0 or len(data) > MAX_HEADER_BYTES:
            return b""
        conn.settimeout(remaining)
        try:
            chunk = conn.recv(4096)
        except socket.timeout:
            return b""
        if not chunk:
            return b""
        data += chunk
    return data


def authorized(head):
    for line in head.split(b"\r\n\r\n", 1)[0].split(b"\r\n")[1:]:
        name, sep, value = line.partition(b":")
        if sep and name.strip().lower() == b"authorization":
            return hmac.compare_digest(value.strip(), EXPECTED)
    return False


def pump(left, right):
    sockets = [left, right]
    try:
        while True:
            readable, _, _ = select.select(sockets, [], [])
            for source in readable:
                data = source.recv(65536)
                if not data:
                    return
                (right if source is left else left).sendall(data)
    finally:
        for sock in sockets:
            try:
                sock.close()
            except OSError:
                pass


class Handler(socketserver.BaseRequestHandler):
    def handle(self):
        head = read_headers(self.request)
        if not head:
            return
        if not authorized(head):
            self.request.sendall(b"HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
            return
        upstream = socket.create_connection(("127.0.0.1", UPSTREAM_PORT), timeout=5)
        upstream.settimeout(None)
        self.request.settimeout(None)
        upstream.sendall(head)
        pump(self.request, upstream)


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


with Server(("0.0.0.0", LISTEN_PORT), Handler) as server:
    server.serve_forever()`

/**
 * The observer image. Built with no context (`docker build -`), so the entrypoint and the CDP relay
 * are heredocs. The entrypoint waits for the VNC password at `/run/observer/passwd` and the CDP
 * token at `/run/observer/cdp-token`, which the observer writes over `docker exec` stdin; x11vnc
 * deletes the first once read (`rm:`) and the relay the second.
 */
export const SANDBOX_BROWSER_DOCKERFILE = [
  `FROM ${SANDBOX_BROWSER_BASE_IMAGE}`,
  'RUN apt-get update \\',
  '  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \\',
  '    bash ca-certificates chromium fonts-liberation novnc python3 websockify x11vnc xvfb \\',
  '  && rm -rf /var/lib/apt/lists/*',
  'RUN useradd --uid 1000 --create-home --shell /bin/bash observer \\',
  '  && install -d -o observer -g observer -m 700 /run/observer',
  "COPY --chmod=755 <<'EOF' /usr/local/bin/loopzero-cdp-relay",
  CDP_RELAY,
  'EOF',
  "COPY --chmod=755 <<'EOF' /usr/local/bin/loopzero-observer",
  '#!/bin/bash',
  'set -Eeuo pipefail',
  'export DISPLAY=:1 HOME=/tmp/observer-home',
  'mkdir -p "$HOME"',
  'Xvfb :1 -screen 0 "${LOOPZERO_OBSERVER_SCREEN:-1280x800x24}" -nolisten tcp &',
  'for _ in $(seq 100); do [ -S /tmp/.X11-unix/X1 ] && break; sleep 0.1; done',
  'chromium --no-sandbox --disable-dev-shm-usage --disable-gpu --no-first-run --no-default-browser-check \\',
  '  --remote-debugging-address=127.0.0.1 --remote-debugging-port=9223 \\',
  '  --user-data-dir="$HOME/chromium" "${LOOPZERO_OBSERVER_START_URL:-about:blank}" >/dev/null 2>&1 &',
  'for _ in $(seq 600); do [ -s /run/observer/passwd ] && [ -s /run/observer/cdp-token ] && break; sleep 0.1; done',
  "[ -s /run/observer/passwd ] && [ -s /run/observer/cdp-token ] || { echo 'loopzero-observer: no VNC password or CDP token under /run/observer' >&2; exit 1; }",
  `python3 /usr/local/bin/loopzero-cdp-relay ${String(SANDBOX_BROWSER_CDP_PORT)} 9223 &`,
  'view=()',
  '[ "${LOOPZERO_OBSERVER_VIEW_ONLY:-1}" = 1 ] && view=(-viewonly)',
  'x11vnc -display :1 -rfbport 5900 -localhost -shared -forever -quiet -passwdfile rm:/run/observer/passwd "${view[@]}" &',
  `websockify --web /usr/share/novnc ${String(SANDBOX_BROWSER_NOVNC_PORT)} localhost:5900 &`,
  'wait -n',
  'EOF',
  'USER observer',
  `EXPOSE ${String(SANDBOX_BROWSER_NOVNC_PORT)} ${String(SANDBOX_BROWSER_CDP_PORT)}`,
  'CMD ["/usr/local/bin/loopzero-observer"]',
  '',
].join('\n')

/** The observer image's tag: the first 16 hex digits of the Dockerfile's SHA-256. */
export const SANDBOX_BROWSER_IMAGE = `loopzero-sandbox-browser:${createHash('sha256')
  .update(SANDBOX_BROWSER_DOCKERFILE)
  .digest('hex')
  .slice(0, 16)}`
