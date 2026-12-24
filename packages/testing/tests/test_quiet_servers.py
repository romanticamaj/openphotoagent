"""回歸: the fake servers of the tests say nothing when a client leaves.

On windows-latest every test had passed, but a handler thread was still printing the traceback of a dropped connection
when the interpreter shut down: "could not acquire lock for <stderr>", exit code 1.
"""

import http.client
import socket
import struct
import sys
import threading
from typing import Any

import pytest
from opagent_testing.hfserver import HfFile, HfServer
from opagent_testing.immich_server import FakeImmich
from opagent_testing.packserver import PackServer, TestKey

LINGER_0 = struct.pack("hh" if sys.platform == "win32" else "ii", 1, 0)


def handlers() -> list[threading.Thread]:
    return [t for t in threading.enumerate() if "process_request_thread" in t.name and t.is_alive()]


def make(kind: str, tmp_path: Any) -> Any:
    if kind == "hf":
        return HfServer("o/r", [HfFile("a.gguf", 10, seed=1)])
    return FakeImmich() if kind == "immich" else PackServer(tmp_path, TestKey.new())


@pytest.mark.unit
@pytest.mark.tc("VIS-007")
@pytest.mark.parametrize("kind", ["hf", "immich", "pack"])
def test_vis_007_a_client_that_leaves_is_not_an_error(kind: str, tmp_path: Any, capfd: Any) -> None:
    before = set(handlers())
    srv = make(kind, tmp_path).start()
    try:
        s = socket.create_connection(srv._httpd.server_address, timeout=5)
        s.sendall(b"GET /half-a-request")
        wait = threading.Event()
        for _ in range(500):  # until its handler waits for the rest of the line
            if mine := set(handlers()) - before:
                break
            wait.wait(0.01)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, LINGER_0)
        s.close()  # a reset, not a polite end
        assert mine
        for t in mine:
            t.join(5)
            assert not t.is_alive()
    finally:
        srv.stop()
    assert "Traceback" not in capfd.readouterr().err


@pytest.mark.unit
@pytest.mark.tc("VIS-007")
def test_vis_007_a_mistake_in_the_fake_is_still_shown(tmp_path: Any, capfd: Any) -> None:
    srv = make("hf", tmp_path).start()
    try:
        srv._httpd.RequestHandlerClass.do_GET = lambda self: 1 / 0
        with pytest.raises((http.client.HTTPException, ConnectionError)):
            c = http.client.HTTPConnection(*srv._httpd.server_address, timeout=5)
            c.request("GET", "/")
            c.getresponse()
        for t in handlers():
            t.join(5)
    finally:
        srv.stop()
    assert "ZeroDivisionError" in capfd.readouterr().err
