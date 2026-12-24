"""The HTTP server under every fake: a client that leaves is not worth a traceback (VIS-007)."""

from __future__ import annotations

import sys
from http.server import ThreadingHTTPServer
from typing import Any


class QuietHTTPServer(ThreadingHTTPServer):
    """``socketserver`` prints every dropped connection from its handler thread. When that happens while the interpreter
    shuts down, Python aborts and a run in which every test passed ends with exit code 1. Anything else is shown."""

    def handle_error(self, request: Any, client_address: Any) -> None:
        if not isinstance(sys.exc_info()[1], ConnectionError):
            super().handle_error(request, client_address)
