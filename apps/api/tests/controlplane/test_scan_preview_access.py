"""Only members permitted to start a scan may inspect a live scan task."""

import pytest
from opagent_db.schema import source, worker, worker_task
from sqlalchemy import insert


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("STUDIO-SETUP-005")
def test_preview_requires_job_create_before_any_source_lookup(as_role):
    path = "/api/v1/sources/no-such-source/scan-preview?task_id=test"
    viewer = as_role("ws_viewer")
    denied = viewer.get(path)
    assert denied.status_code == 403 and denied.json()["code"] == "FORBIDDEN_ROLE"
    editor = as_role("ws_editor")
    assert editor.get(path).status_code == 404
    assert editor.get(path, headers={"X-OPA-Workspace": "foreign"}).status_code == 404


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("STUDIO-SETUP-005")
def test_multiuser_preview_masks_video_count_even_if_worker_claims_desktop(cp_app, as_role):
    with cp_app.state.opa.engine.begin() as c:
        c.execute(
            insert(worker).values(
                id="test", name="test", roots=[{"alias": "photos"}], capabilities={"deployment": "desktop"}
            )
        )
        c.execute(
            insert(source).values(
                id="one", worker_id="test", workspace_id="default", root_alias="photos", include=["**/*"], exclude=[]
            )
        )
        c.execute(
            insert(worker_task).values(
                id="finished",
                kind="scan",
                status="done",
                worker_id="test",
                payload={"source_id": "one", "count_videos": True},
                result={"video_count": 8},
            )
        )
    editor = as_role("ws_editor")
    result = editor.get("/api/v1/sources/one/scan-preview?task_id=finished")
    assert result.status_code == 200, result.text
    assert result.json() == {"status": "done", "photo_count": 0, "video_count": 0, "assets": []}
