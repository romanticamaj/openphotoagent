"""Tiny self-contained mutation suites. No production package or other process is mutated."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import mutation_runner as runner

FILE = "src/probe_pkg/nested/subject.py"


@pytest.fixture
def mini(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    package = tmp_path / "src" / "probe_pkg"
    (package / "nested").mkdir(parents=True)
    (package / "__init__.py").touch()
    (package / "nested" / "__init__.py").touch()
    (tmp_path / FILE).write_text("VALUE = True\nUNUSED = True\n", encoding="utf-8")
    # A `python -m pytest` invocation from the repo root must not accidentally prefer this package.
    (tmp_path / "probe_pkg").mkdir()
    (tmp_path / "probe_pkg" / "__init__.py").write_text("raise AssertionError('wrong package')", encoding="utf-8")
    monkeypatch.setattr(runner, "ROOT", tmp_path)
    monkeypatch.setattr(runner, "PACKAGES", {"src/probe_pkg/": ("src/probe_pkg", "probe_pkg", ["test_sample.py"])})
    return tmp_path


@pytest.mark.contract
@pytest.mark.tc("MUT-001")
def test_nested_windows_path_shadows_parent_and_subprocess_without_touching_tc(
    mini: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    inventory = mini / "readonly-inventory.json"
    results = mini / "readonly-results.json"
    for path in (inventory, results):
        path.write_text("{}", encoding="utf-8")
    monkeypatch.setenv("OPAGENT_TC_INVENTORY", str(inventory))
    monkeypatch.setenv("OPAGENT_TC_RESULTS", str(results))
    monkeypatch.setenv("OPAGENT_TC_APPEND", "1")
    (mini / "test_sample.py").write_text(
        """
import subprocess, sys, os
from pathlib import Path
import pytest
from probe_pkg.nested import subject

@pytest.mark.tc("MUT-001")
def test_value():
    assert Path(subject.__file__).resolve().is_relative_to(Path(os.environ["PYTHONPATH"]).resolve())
    code = "from probe_pkg.nested import subject; print(subject.__file__)"
    actual = subprocess.check_output([sys.executable, '-c', code], text=True).strip()
    assert Path(actual).resolve() == Path(subject.__file__).resolve()
    assert subject.VALUE
""",
        encoding="utf-8",
    )
    before = (mini / FILE).read_bytes()
    score, survivors = runner.run([FILE.replace("/", "\\")], workers=2, timeout=15)
    assert score == 0.5 and survivors == [f"{FILE}:2:bool"]
    assert (mini / FILE).read_bytes() == before
    assert inventory.read_text(encoding="utf-8") == results.read_text(encoding="utf-8") == "{}"


@pytest.mark.contract
@pytest.mark.tc("MUT-002")
@pytest.mark.parametrize("source", ["def test_baseline(): assert False", "x = 1", "raise RuntimeError('collection')"])
def test_failed_or_empty_baseline_prevents_any_score(mini: Path, source: str) -> None:
    (mini / "test_sample.py").write_text(source, encoding="utf-8")
    with pytest.raises(RuntimeError, match="baseline"):
        runner.run([FILE], workers=1, timeout=15)


@pytest.mark.contract
@pytest.mark.tc("MUT-002")
def test_direct_unit_check_precedes_fixture_setup_but_keeps_entire_inventory(mini: Path) -> None:
    (mini / "test_sample.py").write_text(
        """
import pytest
from probe_pkg.nested import subject

@pytest.fixture
def env(tmp_path):
    if not subject.VALUE: raise ValueError("broken fixture")
    return tmp_path

@pytest.mark.unit
def test_fixture(env): assert env.is_dir()

@pytest.mark.unit
def test_direct(): assert subject.VALUE
""",
        encoding="utf-8",
    )
    score, survived = runner.run([FILE], workers=1, timeout=15)
    assert score == 0.5 and survived == [f"{FILE}:2:bool"]
    rows = _report(mini)
    assert rows[0]["calls"] == 2
    [killed] = [row for row in rows if row.get("status") == "killed"]
    assert killed["failing_test"].endswith("::test_direct")
    assert [row["calls"] for row in rows if row.get("status") == "survived"] == [2]


@pytest.mark.contract
@pytest.mark.tc("MUT-002")
def test_collection_error_in_mutant_is_not_a_kill(mini: Path) -> None:
    (mini / "test_sample.py").write_text(
        "from probe_pkg.nested.subject import VALUE\nif not VALUE: raise RuntimeError('collection')\ndef test_ok(): pass\n",
        encoding="utf-8",
    )
    with pytest.raises(RuntimeError, match=r"subject\.py:1:bool"):
        runner.run([FILE], workers=1, timeout=15)


def _report(root: Path) -> list[dict[str, Any]]:
    [path] = list((root / ".opagent-dev" / "mutation").glob("*.jsonl"))
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]


@pytest.mark.contract
@pytest.mark.tc("MUT-006")
def test_stale_or_unreviewed_lines_stay_in_score(mini: Path) -> None:
    (mini / FILE).write_text("VALUE = True\nUNUSED = True\nOTHER = True\n", encoding="utf-8")
    (mini / "test_sample.py").write_text(
        "from probe_pkg.nested import subject\ndef test_value(): assert subject.VALUE\n", encoding="utf-8"
    )
    (mini / "mutmut-equivalents.txt").write_text(
        f"{FILE}:1:bool\n{FILE}:2:bool  # OLD = True\n{FILE}:3:bool  # OTHER = True\n", encoding="utf-8"
    )
    score, survived = runner.run([FILE], workers=2, timeout=15)
    assert score == 0.5 and survived == [f"{FILE}:2:bool"]
    records = _report(mini)
    assert {r["id"] for r in records if r["type"] == "stale"} == {f"{FILE}:1:bool", f"{FILE}:2:bool"}
    assert records[-1]["excluded"] == 1


@pytest.mark.contract
@pytest.mark.tc("MUT-004")
def test_worker_permission_error_during_test_never_earns_score(mini: Path) -> None:
    (mini / "test_sample.py").write_text(
        "from probe_pkg.nested import subject\ndef test_value():\n"
        "    if not subject.VALUE: raise PermissionError('unsafe workspace')\n",
        encoding="utf-8",
    )
    with pytest.raises(RuntimeError, match=r"subject\.py:1:bool"):
        runner.run([FILE], workers=1, timeout=15)
    assert _report(mini)[-1]["type"] == "error"


@pytest.mark.contract
@pytest.mark.tc("MUT-005")
def test_test_timeout_is_unverified_not_killed(mini: Path) -> None:
    (mini / "test_sample.py").write_text(
        "from probe_pkg.nested import subject\ndef test_value():\n"
        "    if not subject.VALUE: raise TimeoutError('test subprocess timed out')\n",
        encoding="utf-8",
    )
    score, survived = runner.run([FILE], workers=1, timeout=15)
    assert score == 0 and survived == [f"{FILE}:2:bool"]
    summary = _report(mini)[-1]
    assert summary["timeout"] == 1 and summary["total"] == 2 and not summary["killed"]


@pytest.mark.contract
@pytest.mark.tc("MUT-004")
def test_only_independently_verified_bad_import_counts_as_import_kill(mini: Path) -> None:
    (mini / FILE).write_text('VALUE = int("1")\n', encoding="utf-8")
    (mini / "test_sample.py").write_text(
        "from probe_pkg.nested.subject import VALUE\ndef test_value(): assert VALUE == 1\n", encoding="utf-8"
    )
    score, survived = runner.run([FILE], workers=1, timeout=15)
    assert score == 1 and not survived
    records = _report(mini)
    [row] = [r for r in records if r["type"] == "mutant"]
    assert row["status"] == "import-killed" and row["exception"] == "ValueError" and row["trace_line"] == 1
    assert records[-1]["import_killed"] == 1 and records[-1]["killed"] == 0


@pytest.mark.contract
@pytest.mark.tc("MUT-004")
def test_os_error_during_import_cannot_be_scored_as_a_test_kill(mini: Path) -> None:
    (mini / FILE).write_text('if not True: raise OSError("I/O failed")\n', encoding="utf-8")
    (mini / "test_sample.py").write_text(
        "from probe_pkg.nested import subject\ndef test_value(): assert subject\n", encoding="utf-8"
    )
    with pytest.raises(RuntimeError, match=r"subject\.py:1:"):
        runner.run([FILE], workers=1, timeout=15)
    assert _report(mini)[-1]["type"] == "error"


@pytest.mark.contract
@pytest.mark.tc("MUT-005")
def test_progress_and_timeouts_count_in_denominator_without_passing(
    mini: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    (mini / FILE).write_text("".join(f"X{i} = True\n" for i in range(10)), encoding="utf-8")
    (mini / "test_sample.py").write_text(
        "from probe_pkg.nested import subject\ndef test_value(): assert subject.X0\n", encoding="utf-8"
    )
    original = runner._run_process

    def timeouts(args: list[str], cwd: Path, env: dict[str, str], timeout: float) -> int:
        path = Path(env["PYTHONPATH"]) / "probe_pkg" / "nested" / "subject.py"
        if any(f"X{i} = False" in path.read_text(encoding="utf-8") for i in range(2, 10)):
            raise subprocess.TimeoutExpired(args, timeout)
        return int(original(args, cwd, env, timeout))

    monkeypatch.setattr(runner, "_run_process", timeouts)
    score, survived = runner.run([FILE], workers=2, timeout=15)
    assert score == 0.1 and survived == [f"{FILE}:2:bool"]
    assert "10/10" in capsys.readouterr().out
    rows = _report(mini)
    assert sum(row.get("status") == "timeout" for row in rows) == 8
    final = rows[-1]
    assert final["type"] == "summary" and final["timeout"] == 8 and final["total"] == 10 and final["killed"] == 1


@pytest.mark.contract
@pytest.mark.tc("MUT-003")
@pytest.mark.parametrize("hang", [False, True])
def test_owned_descendants_released_on_exit_or_timeout(tmp_path: Path, hang: bool) -> None:
    # Both toy descendants have a short self-imposed limit, even if the tested cleanup is broken.
    pulse = tmp_path / "pulse"
    other = tmp_path / "other"
    stop = tmp_path / "stop"
    ticker = """
import sys,time
from pathlib import Path
for _ in range(240):
    if Path('stop').exists(): break
    with open(sys.argv[1],'ab') as f: f.write(b'.')
    time.sleep(.05)
"""
    launcher = f"""
import sys,time,subprocess
from pathlib import Path
subprocess.Popen([sys.executable, '-c', {ticker!r}, 'pulse'])
while not Path('pulse').exists(): time.sleep(.02)
if {hang}: time.sleep(8)
"""
    sentinel = subprocess.Popen([sys.executable, "-c", ticker, "other"], cwd=tmp_path)
    try:
        args = [sys.executable, "-c", launcher]
        if hang:
            with pytest.raises(subprocess.TimeoutExpired):
                runner._run_process(args, tmp_path, dict(os.environ), 2)
        else:
            assert runner._run_process(args, tmp_path, dict(os.environ), 5) == 0
        size = pulse.stat().st_size
        sibling_size = other.stat().st_size
        time.sleep(0.25)
        assert pulse.stat().st_size == size and other.stat().st_size > sibling_size
        pulse.rename(tmp_path / "released")
    finally:
        stop.touch()
        sentinel.wait(timeout=5)
