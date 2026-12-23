"""FACE-UI-093: the fake model host also answers for a GitHub release zip, the way the worker's downloader asks."""

import asyncio
from pathlib import Path

import pytest
from opagent_testing.hfserver import HfFile, HfServer

ASSET = "org/repo/releases/download/v1/pack.zip"


@pytest.mark.unit
@pytest.mark.tc("FACE-UI-093")
def test_face_ui_093_the_release_zip_yields_the_pinned_member(tmp_path: Path) -> None:
    from opagent_worker.downloads import CancelToken, DlFile, Downloader

    member = HfFile("model.onnx", 200_000, seed=3)
    srv = HfServer("a/b", [HfFile("x.onnx", 10)])
    zipped = srv.release(ASSET, member, HfFile("other.onnx", 1000))
    srv.start()
    try:
        d = Downloader(tmp_path, sources=[srv.url], archive_base=srv.url, disk_margin=0, reserve_floor=0)
        f = DlFile.of(
            {
                "repo": "org/repo",
                "revision": "v1",
                "path": member.path,
                "size": member.size,
                "sha256": member.sha256,
                "archive": {"asset": ASSET, "member": member.path, "size": zipped.size},
            }
        )
        res = asyncio.run(d.download("op", [f], CancelToken()))
    finally:
        srv.stop()
    assert res.status == "done"
    assert [r["path"] for r in srv.gets()] == [f"/{ASSET}", f"/cdn/{zipped.sha256}"]
