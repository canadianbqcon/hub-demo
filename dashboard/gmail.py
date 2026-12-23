from __future__ import annotations

import logging
import base64
import re
import time
from html import unescape

import google_auth
from config import CONFIG_DIR
from google.auth.exceptions import TransportError
from google_auth import CREDENTIALS_FILE  # noqa: F401  (module surface)

logger = logging.getLogger(__name__)

TOKEN_FILE = CONFIG_DIR / "gmail_token.json"

SCOPES = ["https://www.googleapis.com/auth/gmail.modify"]

# Gmail keeps its own is_authenticated: it probes liveness with a forced refresh,
# which the other connectors don't need.
_auth = google_auth.GoogleAuth(TOKEN_FILE, SCOPES)

has_credentials = _auth.has_credentials
needs_reauth = _auth.needs_reauth
get_auth_url = _auth.get_auth_url
handle_callback = _auth.handle_callback
_load_creds = _auth.load_creds

_auth_cache: dict = {}  # {"mtime": float, "ok": bool}
_retry_at = 0.0         # after a network failure, no new probe before this (monotonic)


def is_authenticated() -> bool:
    """True only when a token exists AND can produce usable credentials.

    A token whose refresh token has been revoked or expired returns False —
    the file existing is not enough. This is what lets the dashboard show an
    honest "gmail disconnected" state instead of a green dot over an empty
    panel. Result is memoized against the token file's mtime so the repeated
    calls in one page render don't each hit Google; re-auth rewrites the file,
    which changes the mtime and busts the cache. A probe the network broke says
    nothing about the sign-in, so it is not remembered: the last known answer
    stands and the next probe waits a minute."""
    global _retry_at
    if not TOKEN_FILE.exists():
        return False
    try:
        mtime = TOKEN_FILE.stat().st_mtime
    except OSError:
        return False
    if _auth_cache.get("mtime") == mtime:
        return _auth_cache["ok"]
    if time.monotonic() < _retry_at:
        return _auth_cache.get("ok", True)
    try:
        _load_creds(force_refresh=True)
        ok = True
    except Exception as e:
        if isinstance(e, TransportError) or getattr(e, "retryable", False):
            logger.warning("gmail sign-in check could not reach Google: %s", e)
            _retry_at = time.monotonic() + 60
            return _auth_cache.get("ok", True)
        ok = False
    # _load_creds rewrites the token file on a successful refresh, changing the
    # mtime; re-read it so the cache key matches the file we'll see next call.
    try:
        mtime = TOKEN_FILE.stat().st_mtime
    except OSError:
        pass
    _auth_cache["mtime"] = mtime
    _auth_cache["ok"] = ok
    return ok


def _get_service():
    return _auth.service("gmail", "v1")


def _first_part(payload: dict, mime: str) -> str:
    """Decoded body of the first part of this mime type, depth first; '' when none."""
    data = payload.get("body", {}).get("data", "")
    if payload.get("mimeType", "") == mime and data:
        return base64.urlsafe_b64decode(data + "==").decode("utf-8", errors="replace")
    for part in payload.get("parts", []):
        found = _first_part(part, mime)
        if found:
            return found
    return ""


def _extract_text(payload: dict) -> str:
    """Readable text from a Gmail message payload. Prefers plain text, but takes the stripped HTML
    when the plain part is only a "view in browser" stub: Banana Republic's order mail carries
    ~300 characters of links as text/plain and the order itself only in the HTML (2026-11-27), so
    the order scan read nothing."""
    plain = _first_part(payload, "text/plain")
    html = _first_part(payload, "text/html")
    if not html:
        return plain
    text = _strip_html(html)
    words = lambda s: len(re.sub(r"https?://\S+|\s+", "", s))  # noqa: E731
    # ponytail: HTML over 3x the plain part's non-link text means the plain part is a stub
    # (Banana Republic: 354 vs 3,500); tune the factor if a real plain mail flips to HTML
    if not plain or words(text) > 3 * words(plain):
        return text
    return plain


def _strip_html(html: str) -> str:
    html = re.sub(r"<style[^>]*>.*?</style>", "", html, flags=re.DOTALL | re.IGNORECASE)
    html = re.sub(r"<script[^>]*>.*?</script>", "", html, flags=re.DOTALL | re.IGNORECASE)
    html = re.sub(r"<(?:br|p|div|tr|h[1-6])[^>]*>", "\n", html, flags=re.IGNORECASE)
    html = re.sub(r"<[^>]+>", "", html)
    # entities decoded, then the invisible preheader padding (figure space, CGJ, soft hyphen) dropped
    html = re.sub(r"[ ͏­​‌‍﻿]", "", unescape(html)).replace("\xa0", " ")
    html = re.sub(r"[ \t]+", " ", html)
    return re.sub(r"\n\s*\n+", "\n\n", html).strip()

