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

// What the two proxies below share: one header block read within five seconds and 64 KiB, then raw
// bytes both ways.
const PROXY_PARTS = String.raw`import select, socket, socketserver, time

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


def pump(left, right, left_ended=lambda: None):
    sockets = [left, right]
    for sock in sockets:
        sock.settimeout(None)
    try:
        while True:
            readable, _, _ = select.select(sockets, [], [])
            for source in readable:
                data = source.recv(65536)
                if not data:
                    if source is left:
                        left_ended()
                    return
                (right if source is left else left).sendall(data)
    except OSError:
        left_ended()
    finally:
        for sock in sockets:
            try:
                sock.close()
            except OSError:
                pass


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True`

// The CDP relay, after OpenClaw's sandbox browser relay: a constant-time compare of the Authorization
// header, then raw bytes. The token is read from a file the observer writes over `docker exec` stdin,
// and the file is removed. A WebSocket with the lifeline header takes Chromium down when its client goes
// away, before Chromium can see it: it would send every request that client was holding.
const CDP_RELAY = String.raw`import hmac, os, signal, socket, socketserver, sys, time

from loopzero_proxy import Server, pump, read_headers

TOKEN_FILE = "/run/observer/cdp-token"
with open(TOKEN_FILE, encoding="ascii") as handle:
    TOKEN = handle.read().strip()
os.remove(TOKEN_FILE)
if not TOKEN:
    sys.exit("loopzero-cdp-relay: the CDP token file was empty")
EXPECTED = ("Bearer " + TOKEN).encode("ascii")
LISTEN_PORT = int(sys.argv[1])
UPSTREAM_PORT = int(sys.argv[2])
BROWSER_PID = int(sys.argv[3])


def header(head, wanted):
    for line in head.split(b"\r\n\r\n", 1)[0].split(b"\r\n")[1:]:
        name, sep, value = line.partition(b":")
        if sep and name.strip().lower() == wanted:
            return value.strip()
    return b""


def end_browser():
    try:
        os.kill(BROWSER_PID, signal.SIGKILL)
        time.sleep(0.2)
    except ProcessLookupError:
        pass


class Handler(socketserver.BaseRequestHandler):
    def handle(self):
        head = read_headers(self.request)
        if not head:
            return
        if not hmac.compare_digest(header(head, b"authorization"), EXPECTED):
            self.request.sendall(b"HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
            return
        upstream = socket.create_connection(("127.0.0.1", UPSTREAM_PORT), timeout=5)
        upstream.sendall(head)
        if not header(head, b"upgrade"):
            # The client would send its next request on this connection, where nobody reads the headers.
            answer = read_headers(upstream)
            self.request.sendall(answer.replace(b"\r\n", b"\r\nConnection: close\r\n", 1))
            pump(self.request, upstream)
        elif header(head, b"x-loopzero-lifeline"):
            pump(self.request, upstream, end_browser)
        else:
            pump(self.request, upstream)


with Server(("0.0.0.0", LISTEN_PORT), Handler) as server:
    server.serve_forever()`

// The proxy Chromium goes through under `blockPrivateNetwork`. It resolves the name itself and
// connects to the address it checked, so a name that answers differently the second time gains nothing.
const PUBLIC_ONLY_PROXY = String.raw`import ipaddress, socket, socketserver, sys
from urllib.parse import urlsplit

from loopzero_proxy import Server, pump, read_headers

# Addresses that carry an IPv4 address inside and would reach it through a translator.
TRANSLATED = [ipaddress.ip_network("64:ff9b::/96"), ipaddress.ip_network("2002::/16")]


class Refused(Exception):
    pass


def is_public(address):
    ip = ipaddress.ip_address(address.split("%")[0])
    if ip.version == 6:
        if ip.ipv4_mapped is not None:
            ip = ip.ipv4_mapped
        elif any(ip in network for network in TRANSLATED):
            return False
    return ip.is_global and not ip.is_multicast


def connect(host, port):
    found = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    if not all(is_public(entry[4][0]) for entry in found):
        raise Refused(host)
    last = OSError("no address")
    for family, kind, protocol, _, address in found:
        upstream = socket.socket(family, kind, protocol)
        upstream.settimeout(10)
        try:
            upstream.connect(address)
            return upstream
        except OSError as error:
            upstream.close()
            last = error
    raise last


class Handler(socketserver.BaseRequestHandler):
    def answer(self, status, body):
        payload = body.encode("utf-8")
        self.request.sendall(
            ("HTTP/1.1 " + status + "\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\nContent-Length: " + str(len(payload)) + "\r\n\r\n").encode("ascii") + payload
        )

    def handle(self):
        data = read_headers(self.request)
        if not data:
            return
        head, rest = data.split(b"\r\n\r\n", 1)
        lines = head.split(b"\r\n")
        try:
            method, target, version = lines[0].decode("latin-1").split(" ")
            url = urlsplit("//" + target if method == "CONNECT" else target)
            host, port = url.hostname, url.port or 80
            if not host or (method != "CONNECT" and url.scheme != "http"):
                raise ValueError(target)
        except ValueError:
            self.answer("400 Bad Request", "not a proxy request")
            return
        try:
            upstream = connect(host, port)
        except Refused:
            self.answer("403 Forbidden", "this browser opens public addresses only")
            return
        except (OSError, UnicodeError):
            self.answer("502 Bad Gateway", "the site did not answer")
            return
        if method == "CONNECT":
            self.request.sendall(b"HTTP/1.1 200 Connection established\r\n\r\n")
        else:
            # One request per connection, so the next one, maybe for another host, is checked too.
            path = (url.path or "/") + ("?" + url.query if url.query else "")
            kept = [line for line in lines[1:] if line.split(b":", 1)[0].strip().lower() not in (b"connection", b"proxy-connection", b"proxy-authorization")]
            upstream.sendall(b"\r\n".join([(method + " " + path + " HTTP/1.1").encode("latin-1"), *kept, b"Connection: close", b"", b""]))
        if rest:
            upstream.sendall(rest)
        pump(self.request, upstream)


with Server(("127.0.0.1", int(sys.argv[1])), Handler) as server:
    server.serve_forever()`

// Asks Chromium to close over its own DevTools port. On SIGTERM it exits without writing the cookies
// it has not written yet; on `Browser.close` it writes them, session cookies included.
const CLOSE_BROWSER = String.raw`import base64, json, os, socket, sys
from urllib.parse import urlsplit
from urllib.request import urlopen

PORT = int(sys.argv[1])
with urlopen("http://127.0.0.1:%d/json/version" % PORT, timeout=3) as answer:
    path = urlsplit(json.load(answer)["webSocketDebuggerUrl"]).path
message = json.dumps({"id": 1, "method": "Browser.close"}).encode("ascii")
mask = os.urandom(4)
with socket.create_connection(("127.0.0.1", PORT), timeout=3) as conn:
    key = base64.b64encode(os.urandom(16)).decode("ascii")
    conn.sendall(("GET %s HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: %s\r\n\r\n" % (path, PORT, key)).encode("ascii"))
    if b" 101 " not in conn.recv(4096).split(b"\r\n", 1)[0]:
        sys.exit("loopzero-close-browser: Chromium refused the connection")
    conn.sendall(bytes([0x81, 0x80 | len(message)]) + mask + bytes(byte ^ mask[index % 4] for index, byte in enumerate(message)))
    conn.recv(4096)`

/** Where a persistent profile is mounted in the container. */
export const SANDBOX_BROWSER_PROFILE_PATH = '/profile'

/**
 * The observer image. Built with no context (`docker build -`), so the entrypoint and the CDP relay
 * are heredocs. The entrypoint waits for the VNC password at `/run/observer/passwd` and the CDP
 * token at `/run/observer/cdp-token`, which the observer writes over `docker exec` stdin; x11vnc
 * deletes the first once read (`rm:`) and the relay the second. On SIGTERM it asks
 * Chromium to close: Chromium writes cookies to disk every half minute, and the last ones then.
 */
export const SANDBOX_BROWSER_DOCKERFILE = [
  `FROM ${SANDBOX_BROWSER_BASE_IMAGE}`,
  'RUN apt-get update \\',
  '  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \\',
  '    bash ca-certificates chromium fonts-liberation novnc python3 websockify x11vnc xvfb \\',
  '  && rm -rf /var/lib/apt/lists/*',
  'RUN useradd --uid 1000 --create-home --shell /bin/bash observer \\',
  '  && install -d -o observer -g observer -m 700 /run/observer',
  "COPY --chmod=644 <<'EOF' /usr/local/bin/loopzero_proxy.py",
  PROXY_PARTS,
  'EOF',
  "COPY --chmod=755 <<'EOF' /usr/local/bin/loopzero-cdp-relay",
  CDP_RELAY,
  'EOF',
  "COPY --chmod=755 <<'EOF' /usr/local/bin/loopzero-public-only-proxy",
  PUBLIC_ONLY_PROXY,
  'EOF',
  "COPY --chmod=755 <<'EOF' /usr/local/bin/loopzero-close-browser",
  CLOSE_BROWSER,
  'EOF',
  "COPY --chmod=755 <<'EOF' /usr/local/bin/loopzero-observer",
  '#!/bin/bash',
  'set -Eeuo pipefail',
  'export DISPLAY=:1 HOME=/tmp/observer-home',
  'mkdir -p "$HOME"',
  'Xvfb :1 -screen 0 "${LOOPZERO_OBSERVER_SCREEN:-1280x800x24}" -nolisten tcp &',
  'for _ in $(seq 100); do [ -S /tmp/.X11-unix/X1 ] && break; sleep 0.1; done',
  'flags=(--disable-dev-shm-usage --disable-gpu --no-first-run --no-default-browser-check --password-store=basic)',
  '[ "${LOOPZERO_OBSERVER_CHROMIUM_SANDBOX:-0}" = 1 ] || flags+=(--no-sandbox)',
  'if [ "${LOOPZERO_OBSERVER_PUBLIC_ONLY:-0}" = 1 ]; then',
  '  python3 /usr/local/bin/loopzero-public-only-proxy 3128 &',
  // `<-loopback>` sends loopback addresses to the proxy as well, which refuses them.
  '  flags+=(--proxy-server=http://127.0.0.1:3128 "--proxy-bypass-list=<-loopback>" --force-webrtc-ip-handling-policy=disable_non_proxied_udp)',
  'fi',
  'profile="$HOME/chromium"',
  'pages=("${LOOPZERO_OBSERVER_START_URL:-about:blank}")',
  `if [ -d ${SANDBOX_BROWSER_PROFILE_PATH} ]; then`,
  `  profile=${SANDBOX_BROWSER_PROFILE_PATH}`,
  // The lock names the container that wrote it, so after a crash Chromium would refuse the profile.
  '  rm -f "$profile"/Singleton*',
  // Restoring the session keeps the cookies a site ties to it, beside the tabs.
  '  flags+=(--restore-last-session --hide-crash-restore-bubble)',
  // A profile that was used opens on its own tabs.
  '  [ -n "${LOOPZERO_OBSERVER_START_URL:-}" ] || [ ! -d "$profile/Default" ] || pages=()',
  'fi',
  // What Chromium says is kept only up to a size, for the reason it gives when it stops by itself.
  'chromium "${flags[@]}" --remote-debugging-address=127.0.0.1 --remote-debugging-port=9223 \\',
  '  --user-data-dir="$profile" "${pages[@]}" >/dev/null 2> >(head -c 65536 >/tmp/chromium.log; cat >/dev/null) &',
  'browser=$!',
  `trap 'python3 /usr/local/bin/loopzero-close-browser 9223 || kill -TERM "$browser" || true; wait "$browser" || true; exit 0' TERM`,
  'for _ in $(seq 600); do [ -s /run/observer/passwd ] && [ -s /run/observer/cdp-token ] && break; sleep 0.1; done',
  "[ -s /run/observer/passwd ] && [ -s /run/observer/cdp-token ] || { echo 'loopzero-observer: no VNC password or CDP token under /run/observer' >&2; exit 1; }",
  `python3 /usr/local/bin/loopzero-cdp-relay ${String(SANDBOX_BROWSER_CDP_PORT)} 9223 "$browser" &`,
  'view=()',
  '[ "${LOOPZERO_OBSERVER_VIEW_ONLY:-1}" = 1 ] && view=(-viewonly)',
  'x11vnc -display :1 -rfbport 5900 -localhost -shared -forever -quiet -passwdfile rm:/run/observer/passwd "${view[@]}" &',
  `websockify --web /usr/share/novnc ${String(SANDBOX_BROWSER_NOVNC_PORT)} localhost:5900 &`,
  'wait -n || true',
  'kill -0 "$browser" 2>/dev/null || { echo "loopzero-observer: Chromium stopped by itself:"; tail -n 5 /tmp/chromium.log; } >&2',
  'exit 1',
  'EOF',
  'USER observer',
  `EXPOSE ${String(SANDBOX_BROWSER_NOVNC_PORT)} ${String(SANDBOX_BROWSER_CDP_PORT)}`,
  'CMD ["/usr/local/bin/loopzero-observer"]',
  '',
].join('\n')

const DOCKERFILE_DIGEST = createHash('sha256')
  .update(SANDBOX_BROWSER_DOCKERFILE)
  .digest('hex')
  .slice(0, 16)

/** The observer image's tag: the first 16 hex digits of the Dockerfile's SHA-256. */
export const SANDBOX_BROWSER_IMAGE = `loopzero-sandbox-browser:${DOCKERFILE_DIGEST}`

/**
 * The same image as `.github/workflows/sandbox-browser-image.yml` builds and publishes it, so a
 * machine downloads it in place of installing Chromium.
 */
export const SANDBOX_BROWSER_PUBLISHED_IMAGE = `ghcr.io/getloopscale/${SANDBOX_BROWSER_IMAGE}`
