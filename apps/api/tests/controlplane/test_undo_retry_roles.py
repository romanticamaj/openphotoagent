"""The retry uses the same permission as an initial undo."""

import pytest


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("OUT-UNDO-016")
def test_retry_is_never_available_to_a_plain_editor(cp_app, as_role):
    endpoint = "/api/v1/output-plans/nonexistent/undo/retry"
    r = as_role("ws_editor").post(endpoint)
    assert r.status_code == 403 and r.json()["code"] == "FORBIDDEN_ROLE"
    assert as_role("ws_admin").post(endpoint).status_code == 404
