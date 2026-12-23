"""Serving for the Hub: use the port systemd holds, and finish running requests before stopping.

hub-dashboard.socket owns port 5002 on the PC and hands its open sockets to each new Hub, so a
request made during a restart waits in the kernel's line and is answered by the next one. Anywhere
else (the Mac, a test, a hand-run Hub) nothing is passed and the Hub binds its own.
Installed by <vault-code>/bin/install-hub-socket.sh; check: tests/test_restart_gap.py.
"""
import os
import select
import signal
import socket
import threading
import time
import uuid

from werkzeug.serving import ThreadedWSGIServer, WSGIRequestHandler

BOOT_ID = uuid.uuid4().hex[:12]
STARTED = time.monotonic()
listening = None  # when this Hub took the port; a request older than that waited through the restart
DRAIN_S = 5.0    # the unit's TimeoutStopSec is 10
FRESH_S = 0.5    # a connection this new may still be sending its request; older silent ones are browser spares


def _passed() -> list[socket.socket]:
    """systemd's sockets (fds 3 and up). Run at import, so no child ever sees the variables."""
    n, pid = os.environ.pop("LISTEN_FDS", ""), os.environ.pop("LISTEN_PID", "")
    os.environ.pop("LISTEN_FDNAMES", None)
    if not n.isdigit() or (pid and pid != str(os.getpid())):
        return []
    out = []
    for fd in range(3, 3 + int(n)):
        os.set_inheritable(fd, False)
        out.append(socket.socket(fileno=fd))
    return out


_SOCKETS = _passed()


def _bind(port: int, hosts) -> list[socket.socket]:
    # Both addresses, or Windows waits ~200 ms on the refused one: it tries ::1 first for
    # `localhost`, and WSL's relay hangs 127.0.0.1 when only :: listens (measured 2026-09-04).
    # All are bound before any listens, so a second copy never answers on one of them.
    out = []
    try:
        for host in hosts:
            family = socket.AF_INET6 if ":" in host else socket.AF_INET
            s = socket.socket(family, socket.SOCK_STREAM)
            out.append(s)
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            if family == socket.AF_INET6:
                s.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
            s.bind((host, port))
        for s in out:
            s.listen(128)
    except OSError:
        for s in out:
            s.close()
        raise
    return out


_lock = threading.Condition()
_RUNNING = None
_conns: dict = {}  # accepted connection -> when it came in, or _RUNNING once its request is read


class _Handler(WSGIRequestHandler):
    protocol_version = "HTTP/1.1"

    def parse_request(self):
        # Blocks for good once _stop holds the lock to exit: a request either runs to its answer or never starts.
        with _lock:
            _conns[self.connection] = _RUNNING
        return super().parse_request()

    def send_header(self, keyword, value):
        if keyword.lower() == "content-type" and str(value).startswith("text/event-stream"):
            _forget(self.connection)  # a live stream never ends by itself
        super().send_header(keyword, value)


class _Server(ThreadedWSGIServer):
    def process_request(self, request, client_address):
        with _lock:
            _conns[request] = time.monotonic()
        super().process_request(request, client_address)

    def shutdown_request(self, request):
        super().shutdown_request(request)
        _forget(request)


def _forget(conn):
    with _lock:
        _conns.pop(conn, None)
        _lock.notify_all()


def _readable(conn) -> bool:
    if conn.fileno() < 0:
        return False
    p = select.poll()
    p.register(conn, select.POLLIN)
    return bool(p.poll(0))


def _waiting() -> bool:
    now = time.monotonic()
    return any(t is _RUNNING or now - t < FRESH_S or _readable(c) for c, t in _conns.items())


def _stop(servers):
    for s in servers:
        s.shutdown()  # new connections now wait in the kernel's line for the next Hub
    end = time.monotonic() + DRAIN_S
    with _lock:
        while _waiting() and time.monotonic() < end:
            _lock.wait(0.05)
        os._exit(0)


def run(app, port: int, hosts=("0.0.0.0", "::"), name: str = "hub dashboard") -> None:  # noqa: S104 -- LAN/Tailscale-only dashboard
    """Serve until SIGTERM, then finish what is running and exit. systemd's sockets, when passed, win over hosts."""
    global listening
    servers = []
    for s in _SOCKETS or _bind(port, hosts):
        host, bound = s.getsockname()[:2]
        servers.append(_Server(host, bound, app, _Handler, fd=s.fileno()))
        s.close()  # the server works on its own copy
    listening = time.monotonic()
    stop = []
    signal.signal(signal.SIGTERM, lambda *_: stop.append(1))
    for s in servers:
        threading.Thread(target=s.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True).start()
    print(f"{name}: listening on {port} after {listening - STARTED:.1f}s", flush=True)
    try:
        # Python runs the handler only once this thread wakes, and a signal that lands on another thread, or just
        # before a plain wait, does not wake it: the Hub then hung until systemd killed it. So it wakes itself.
        while not stop:
            time.sleep(0.05)
    except KeyboardInterrupt:
        pass
    _stop(servers)
