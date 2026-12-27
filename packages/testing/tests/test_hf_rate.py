"""回歸: ``serve_in_child`` limits the whole host, not each connection.

DL-019 needs a 1 GB download that takes 10 s. Downloads read a large file over several connections at once, and each of
them had the full rate: the file was there after 4 s, before the jobs it was meant to disturb had ended.
"""

import multiprocessing as mp
import threading
import time
import urllib.request

import pytest
from opagent_testing.hfserver import serve_in_child

MB = 1024 * 1024


@pytest.mark.unit
@pytest.mark.tc("VIS-010")
def test_vis_010_parallel_connections_share_the_rate() -> None:
    parent, child = mp.Pipe()
    t = threading.Thread(target=serve_in_child, args=(child, "o/r", [("w.onnx", 4 * MB, 1)], 4 * MB), daemon=True)
    t.start()
    url, served = parent.recv()
    got: list[int] = []

    def part(i: int) -> None:
        req = urllib.request.Request(
            f"{url}/cdn/{served[0][2]}", headers={"Range": f"bytes={i * MB}-{(i + 1) * MB - 1}"}
        )
        with urllib.request.urlopen(req, timeout=30) as r:
            got.append(len(r.read()))

    try:
        t0 = time.perf_counter()
        parts = [threading.Thread(target=part, args=(i,)) for i in range(4)]
        for p in parts:
            p.start()
        for p in parts:
            p.join(30)
        secs = time.perf_counter() - t0
    finally:
        parent.send("stop")
        t.join(10)
    assert got == [MB] * 4
    assert secs >= 0.9, f"4 MB at 4 MB/s took {secs:.2f} s over four connections"


@pytest.mark.unit
@pytest.mark.tc("VIS-010")
def test_vis_010_the_shared_rate_is_reached_at_little_cost() -> None:
    """A sleep that ends late is made up for, and the "remote" host leaves the CPU to what is measured."""
    parent, child = mp.Pipe()
    t = threading.Thread(target=serve_in_child, args=(child, "o/r", [("w.onnx", 100 * MB, 1)], 100 * MB), daemon=True)
    t.start()
    url, served = parent.recv()
    sends: list[int] = []
    try:
        t0 = time.perf_counter()
        with urllib.request.urlopen(f"{url}/cdn/{served[0][2]}", timeout=30) as r:
            while piece := r.read(4 * MB):
                sends.append(len(piece))
        secs = time.perf_counter() - t0
    finally:
        parent.send("stop")
        t.join(10)
    assert sum(sends) == 100 * MB
    assert 0.7 <= secs <= 1.5, f"100 MB at 100 MB/s took {secs:.2f} s"
