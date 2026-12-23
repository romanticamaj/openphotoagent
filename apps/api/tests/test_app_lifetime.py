"""Regression: an app must be collectable once nothing references it (09a PERF-008)."""

import gc

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from opagent_api.app import create_app


@pytest.mark.integration
@pytest.mark.tc("PERF-008")
def test_perf_008_released_apps_are_collected(embedded_pg):
    gc.collect()
    before = sum(isinstance(o, FastAPI) for o in gc.get_objects())
    for _ in range(3):
        app = create_app(dsn=embedded_pg.dsn)
        assert TestClient(app).get("/healthz").json()["app"] == "openphotoagent"
        app.state.opa.engine.dispose()
        del app
    gc.collect()
    assert sum(isinstance(o, FastAPI) for o in gc.get_objects()) == before


@pytest.mark.integration
@pytest.mark.tc("PERF-011")
def test_perf_011_a_running_server_does_not_stop_to_look_through_what_it_loaded(embedded_pg):
    """回歸：每隔幾十個請求，GC 會把啟動時載入的約 19 萬個物件掃一遍，停 45 ms（較慢的機器超過 100 ms），捲動時間軸會頓一下。"""
    client = TestClient(create_app(dsn=embedded_pg.dsn))
    before = len(gc.get_objects())
    with client:  # a real server's start and stop
        assert client.get("/healthz").status_code == 200
        assert len(gc.get_objects()) < before / 5
        assert gc.isenabled()  # what requests leave behind is still collected
    assert gc.get_freeze_count() == 0
