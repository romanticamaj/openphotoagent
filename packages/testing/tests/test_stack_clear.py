"""Clearing the last scenario on Windows, where a file that is still being sent cannot be removed (VIS-009)."""

import shutil

import pytest
from opagent_testing import e2e_stack


@pytest.mark.unit
@pytest.mark.tc("VIS-009")
def test_vis_009_a_file_still_being_sent_is_waited_for(tmp_path, monkeypatch):
    """回歸: a thumbnail the browser had just been sent was open for a moment, and five journeys in a row failed in
    their reset, before their first step."""
    held, waits, real = [3], [], shutil.rmtree

    def rmtree(path, *a, **kw):
        if held[0]:
            held[0] -= 1
            raise PermissionError(13, "in use", str(path))
        real(path, *a, **kw)

    monkeypatch.setattr(e2e_stack.shutil, "rmtree", rmtree)
    home = tmp_path / "worker"
    (home / "thumbs").mkdir(parents=True)
    e2e_stack._clear(home, sleep=waits.append)
    assert not home.exists() and len(waits) == 3
    e2e_stack._clear(home, sleep=waits.append)  # nothing there: nothing to do
    assert len(waits) == 3


@pytest.mark.unit
@pytest.mark.tc("VIS-009")
def test_vis_009_a_file_nobody_lets_go_of_is_still_an_error(tmp_path, monkeypatch):
    def rmtree(path, *a, **kw):
        raise PermissionError(13, "in use", str(path))

    monkeypatch.setattr(e2e_stack.shutil, "rmtree", rmtree)
    waits = []
    with pytest.raises(PermissionError):
        e2e_stack._clear(tmp_path, sleep=waits.append)
    assert 5 <= sum(waits) <= 15  # it gives up, and says so
