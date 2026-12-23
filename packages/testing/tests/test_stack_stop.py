"""E2E-S-002, E2E-S-003 (回歸): a worker still busy when its scenario is reset must not write into the next one."""

import threading

import pytest


@pytest.mark.unit
@pytest.mark.tc("VIS-006")
def test_vis_006_a_worker_that_outlives_its_scenario_is_cut_off() -> None:
    from opagent_testing.e2e_stack import Stack

    go_on, wrote = threading.Event(), []

    class Client:
        def post(self, url: str) -> None:
            wrote.append(url)

    class Slow:
        """In the middle of a batch: looks at ``stop`` only after it."""

        client = Client()

        def close(self) -> None: ...

        def run(self) -> None:
            go_on.wait(10)
            self.client.post("/worker-api/v1/embeddings")

    st = Stack.__new__(Stack)
    st.JOIN_S = 0.05
    st.worker, st._retired, st._stop = Slow(), [], threading.Event()
    failed: list[BaseException] = []

    def body(w: Slow = st.worker) -> None:
        try:
            w.run()
        except Exception as e:
            failed.append(e)

    t = st._thread = threading.Thread(target=body, daemon=True)
    t.start()
    st._stop_worker()
    go_on.set()
    t.join(10)
    assert not wrote and "gone" in str(failed[0])
