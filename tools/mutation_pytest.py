"""Child entry point. Verify the imported package and record actual pytest outcomes for the parent."""

from __future__ import annotations

import errno
import hashlib
import importlib.util
import json
import os
import re
import subprocess
import sys
import traceback
from pathlib import Path
from typing import Any


class Evidence:
    def __init__(self) -> None:
        self.inventory = ""
        self.calls = self.failed_calls = self.errors = 0
        self.failing_test = ""
        self.timed_out = False
        self.collection_errors: list[str] = []

    def pytest_collection_modifyitems(self, items: list[Any]) -> None:
        # A direct unit assertion can expose a bad constructor before consumers fail during fixture setup.
        # Keep all selected tests and the same order in the baseline. Run subprocess chaos tests last.
        items.sort(
            key=lambda item: (
                item.get_closest_marker("chaos") is not None,
                item.get_closest_marker("unit") is None,
                len(item.fixturenames),
            )
        )

    def pytest_collection_finish(self, session: Any) -> None:
        selected = "\n".join(item.nodeid for item in session.items)
        self.inventory = hashlib.sha256(selected.encode()).hexdigest()

    def pytest_runtest_logreport(self, report: Any) -> None:
        if report.when == "call":
            self.calls += 1
            self.failed_calls += int(report.failed)
            if report.failed:
                self.failing_test = report.nodeid
        elif report.failed:
            self.errors += 1

    def pytest_collectreport(self, report: Any) -> None:
        if report.failed:
            self.collection_errors.append(report.longreprtext[-4096:])

    def pytest_exception_interact(self, call: Any, report: Any) -> None:
        if getattr(report, "when", None) != "call" or not call.excinfo:
            return
        exc = call.excinfo.value
        if isinstance(exc, TimeoutError | subprocess.TimeoutExpired):
            self.timed_out = True
        elif isinstance(exc, ImportError | PermissionError | MemoryError) or (
            isinstance(exc, OSError) and exc.errno in {errno.ENOSPC, errno.ENOMEM, errno.EMFILE, errno.EROFS, errno.EIO}
        ):
            # A missing dependency, inaccessible workspace or exhausted machine is not a program assertion.
            self.errors += 1


def probe(tmp: Path, relative: str) -> int:
    """An independent interpreter must reproduce a program failure in the mutated module itself."""
    target = tmp / relative
    name = ".".join(Path(relative).with_suffix("").parts)
    try:
        mod = importlib.import_module(name)
        if Path(mod.__file__ or "").resolve() != target:
            return 3
        result: dict[str, Any] = {"status": "imported"}
    except (
        ArithmeticError,
        AssertionError,
        AttributeError,
        KeyError,
        IndexError,
        NameError,
        TypeError,
        ValueError,
        re.error,
    ) as exc:
        frames = [f for f in traceback.extract_tb(exc.__traceback__) if Path(f.filename).resolve() == target]
        if not frames:
            return 3
        result = {"status": "broken", "exception": type(exc).__name__, "trace_line": frames[-1].lineno}
    (tmp / "probe.json").write_text(json.dumps(result), encoding="utf-8")
    return 0


def main(tmp: Path, pkg: str, tests: list[str]) -> int:
    import pytest

    def check_shadow() -> None:
        spec = importlib.util.find_spec(pkg)
        if not spec or not spec.origin or Path(spec.origin).resolve() != tmp / pkg / "__init__.py":
            raise RuntimeError(f"{pkg} is not imported from the isolated package")
        for name, mod in tuple(sys.modules.items()):
            if name == pkg or name.startswith(pkg + "."):
                path = getattr(mod, "__file__", None)
                if path and not Path(path).resolve().is_relative_to(tmp / pkg):
                    raise RuntimeError(f"{name} escaped the isolated package")

    check_shadow()
    evidence = Evidence()
    code = pytest.main(
        ["-x", "-q", "-p", "no:randomly", "--import-mode=importlib", "--basetemp", str(tmp / "tests"), *tests],
        plugins=[evidence],
    )
    check_shadow()
    (tmp / "status.json").write_text(json.dumps(vars(evidence)), encoding="utf-8")
    return int(code)


if __name__ == "__main__":
    root = Path(os.environ["PYTHONPATH"]).resolve()
    sys.path.insert(0, str(root))
    with (root / "pytest.log").open("w", encoding="utf-8") as log:
        sys.stdout = sys.stderr = log
        try:
            status = probe(root, sys.argv[2]) if sys.argv[1] == "--probe" else main(root, sys.argv[1], sys.argv[2:])
        except Exception:
            traceback.print_exc(file=log)
            status = 3
    sys.exit(status)
