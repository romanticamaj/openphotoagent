"""`opagent api` without the desktop shell (also what `opagent dev` and the Docker image run): ADR-0082."""

import json
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

import httpx
import pytest
from opagent_testing import winproc


@pytest.fixture
def stop():
    procs = []
    yield procs.append
    for p in procs:
        p.terminate()
        p.wait(10)


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _wait_run(home: Path, p, timeout=120.0):
    f = home / "run" / "api.json"
    t0 = time.monotonic()  # noqa: TID251 - waiting on a real subprocess
    while time.monotonic() - t0 < timeout:  # noqa: TID251
        if f.exists():
            try:
                return json.loads(f.read_text(encoding="utf-8"))
            except (json.JSONDecodeError, PermissionError):
                pass
        if p.poll() is not None:
            raise AssertionError(p.stdout.read().decode()[-2000:])
        time.sleep(0.1)  # noqa: TID251
    raise AssertionError("run/api.json never appeared")


def _listening(port: int) -> list[str]:
    if sys.platform == "win32":
        return winproc.listening_hosts(port)
    out = []
    for name in ("/proc/net/tcp", "/proc/net/tcp6"):
        if not Path(name).exists():
            continue
        for line in Path(name).read_text(encoding="utf-8").splitlines()[1:]:
            local, state = line.split()[1], line.split()[3]
            if state == "0A" and int(local.split(":")[1], 16) == port:
                out.append(local.split(":")[0])
    return out


def _launch(dsn, home: Path, port: int, *args: str, env=None, stdin=subprocess.DEVNULL):
    keep = {k: v for k, v in os.environ.items() if k == "OPAGENT_PG_BIN" or not k.startswith("OPAGENT_")}
    argv = [sys.executable, "-I", "-m", "opagent_cli", "api", "--dsn", dsn, "--port", str(port), "--home", str(home)]
    return subprocess.Popen(
        [*argv, *args], stdin=stdin, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env={**keep, **(env or {})}
    )


def _output(p) -> str:
    p.terminate()
    out, _ = p.communicate(timeout=30)
    return out.decode(errors="replace")


@pytest.mark.integration
@pytest.mark.tc("DESK-064", "DESK-068")
def test_desk_068_api_without_a_token_checks_host_and_says_who_can_approve(embedded_pg, tmp_path, stop):
    home, port = tmp_path / "plain", _free_port()
    p = _launch(embedded_pg.dsn, home, port)
    stop(p)
    _wait_run(home, p)
    url = f"http://127.0.0.1:{port}/api/v1/capabilities"
    assert httpx.get(url).status_code == 200
    assert httpx.get(f"http://localhost:{port}/healthz").status_code == 200
    r = httpx.get(url, headers={"Host": f"evil.example:{port}"})  # DNS rebinding
    assert r.status_code == 403 and r.json()["code"] == "HOST_NOT_ALLOWED"
    assert httpx.get(url, headers={"Origin": "http://evil.example"}).status_code == 403
    lines = [x for x in _output(p).splitlines() if "local-processes" in x]
    assert len(lines) == 1, lines  # one line, once
    assert "approval_trust=local-processes" in lines[0] and "ADR-0082" in lines[0]


@pytest.mark.integration
@pytest.mark.tc("DESK-065")
def test_desk_065_allowed_hosts_comes_from_the_environment(embedded_pg, tmp_path, stop):
    home, port = tmp_path / "proxied", _free_port()
    p = _launch(embedded_pg.dsn, home, port, env={"OPAGENT_ALLOWED_HOSTS": "photos.example.org, nas.local"})
    stop(p)
    _wait_run(home, p)
    url = f"http://127.0.0.1:{port}/api/v1/capabilities"
    assert httpx.get(url, headers={"Host": "photos.example.org"}).status_code == 200
    assert httpx.get(url, headers={"Host": f"nas.local:{port}"}).status_code == 200
    assert httpx.get(url, headers={"Host": "evil.example"}).status_code == 403
    assert httpx.get(url).status_code == 200


@pytest.mark.integration
@pytest.mark.tc("DESK-068")
def test_desk_068_lan_without_the_shell_does_not_start(embedded_pg, tmp_path, stop):
    """`--lan` without `--token-stdin` used to bind every interface with no login at all."""
    home, port = tmp_path / "lan", _free_port()
    r = subprocess.run(
        [sys.executable, "-I", "-m", "opagent_cli", "lan-password", "--home", str(home)],
        input=b"correct horse\n",
        capture_output=True,
        timeout=60,
    )
    assert r.returncode == 0, r.stderr
    p = _launch(embedded_pg.dsn, home, port, "--lan")
    stop(p)
    try:
        out, _ = p.communicate(timeout=60)
    except subprocess.TimeoutExpired:
        hosts = _listening(port)
        open_to_all = httpx.get(f"http://127.0.0.1:{port}/api/v1/capabilities").status_code
        raise AssertionError(f"started: listening on {hosts}, capabilities without login → {open_to_all}") from None
    assert p.returncode == 2, out.decode()[-2000:]
    assert b"LAN_NEEDS_LAUNCH_TOKEN" in out and b"--token-stdin" in out
    assert not (home / "run" / "api.json").exists() and _listening(port) == []
    assert json.loads((home / "config" / "lan.json").read_text(encoding="utf-8"))["password_hash"]


@pytest.mark.tc("DESK-069")
def test_dev_gives_the_worker_the_port_the_api_will_really_use():
    """回歸：`opagent dev` 要的 port 綁不到時，API 改用別的 port，Worker 卻仍連原本那個，永遠連不上。"""
    from opagent_cli.main import _dev_socket

    free = _free_port()
    with _dev_socket(free, "127.0.0.1") as held:
        assert held.getsockname()[1] == free  # bindable: the one that was asked for
    with socket.socket() as taken:
        taken.bind(("127.0.0.1", 0))
        taken.listen(1)
        busy = taken.getsockname()[1]
        with _dev_socket(busy, "127.0.0.1") as held:
            # held by something that is not this app: another port, known before the worker starts
            assert held.getsockname()[1] != busy


@pytest.mark.tc("DESK-070")
def test_dev_does_not_hand_the_worker_to_a_stranger_that_answers(monkeypatch, tmp_path):
    """回歸：佔用 port 的程式只要回應 /healthz 就被當成自己人，Worker 會連到它。同一個 app、同一個資料夾也不保留：說明已在執行並結束，不啟動 Worker。"""
    from opagent_cli import main

    monkeypatch.setattr(main, "_home", lambda: tmp_path)
    mine = main.data_fingerprint(tmp_path)
    with socket.socket() as taken:
        taken.bind(("127.0.0.1", 0))
        taken.listen(1)
        busy = taken.getsockname()[1]
        for answer in ({"app": "something-else"}, {"app": "openphotoagent", "data_fp": "another-folder"}):
            monkeypatch.setattr(main, "_probe", lambda _port, answer=answer: answer)
            with main._dev_socket(busy, "127.0.0.1") as held:
                assert held.getsockname()[1] != busy
        monkeypatch.setattr(main, "_probe", lambda _port: {"app": "openphotoagent", "data_fp": mine})
        # this app, this folder: said so and stopped here, before a worker is started against a port this
        # process did not bind (a second review: an answer on a port is not an identity)
        with pytest.raises(SystemExit) as stopped:
            main._dev_socket(busy, "127.0.0.1")
        assert stopped.value.code == 3


@pytest.mark.tc("DESK-071")
def test_dev_keeps_the_port_bound_from_the_choice_until_the_api_serves_on_it():
    """回歸：選好 port 後關掉再重綁，中間的空檔別的程式可以搶走，Worker 就連到它。選好的 socket 一直握著，API 直接用它。"""
    import argparse

    from opagent_cli.main import _dev_socket, _listening

    held = _dev_socket(_free_port(), "127.0.0.1")
    try:
        port = held.getsockname()[1]
        with socket.socket() as rival, pytest.raises(OSError):  # nobody else can take it while it is held
            rival.bind(("127.0.0.1", port))
        # the API serves on that very socket: no second bind
        assert _listening(argparse.Namespace(port=port, sock=held), "127.0.0.1") is held
    finally:
        held.close()
    # without one handed over, `opagent api` binds its own as before
    own = _listening(argparse.Namespace(port=_free_port()), "127.0.0.1")
    assert own is not None
    own.close()
