"""Small AST mutation-testing engine (docs/09 §5.6). Each mutant is a copy of the target package with one
mutated file, shadowed onto PYTHONPATH (the working tree is never modified), so mutants run in parallel.

Operators: comparison swaps, and/or swap, `not` removal, numeric constant +1, boolean constant flip,
string constant prefix (non-docstring), `return x` -> `return None`.
"""

from __future__ import annotations

import ast
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any, TextIO

sys.path.insert(0, str(Path(__file__).resolve().parent))
from mutation_process import run_process as _run_process

ROOT = Path(__file__).resolve().parents[1]
CHILD = Path(__file__).with_name("mutation_pytest.py").resolve()
SWAP = {
    ast.Eq: ast.NotEq,
    ast.NotEq: ast.Eq,
    ast.Lt: ast.LtE,
    ast.LtE: ast.Lt,
    ast.Gt: ast.GtE,
    ast.GtE: ast.Gt,
    ast.In: ast.NotIn,
    ast.NotIn: ast.In,
    ast.Is: ast.IsNot,
    ast.IsNot: ast.Is,
}
PACKAGES = {  # file prefix -> (package dir, import name, test paths)
    "packages/core/src/opagent_core/": ("packages/core/src/opagent_core", "opagent_core", ["packages/core/tests"]),
    "packages/fs-sandbox/src/opagent_fs/": (
        "packages/fs-sandbox/src/opagent_fs",
        "opagent_fs",
        ["packages/fs-sandbox/tests"],
    ),
}


def _docstring_ids(tree: ast.AST) -> set[int]:
    ids = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Module | ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef) and node.body:
            first = node.body[0]
            if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant):
                ids.add(id(first.value))
    return ids


def _excluded_ids(tree: ast.AST) -> set[int]:
    """Nodes whose mutation cannot change observable behaviour on this runner (reviewed rules, see
    docs/mutation-equivalents.md): f-string pieces and exception messages, decorator keyword arguments
    (``@dataclass(frozen=True)``), type annotations (``Literal[...]``) and ``sys.platform`` comparisons (those
    branches are exercised by the CI OS matrix)."""
    ids: set[int] = set()

    def all_ids(n: ast.AST) -> None:
        for x in ast.walk(n):
            ids.add(id(x))

    for node in ast.walk(tree):
        if isinstance(node, ast.JoinedStr):
            all_ids(node)
        elif isinstance(node, ast.Raise) and isinstance(node.exc, ast.Call):
            for a in (
                node.exc.args[1:]
                if node.exc.args
                and isinstance(node.exc.args[0], ast.Constant)
                and node.exc.args[0].value.__class__ is str
                and len(node.exc.args) > 1
                else node.exc.args
            ):
                if isinstance(a, ast.Constant) and isinstance(a.value, str) and " " in a.value:
                    ids.add(id(a))
        elif isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef):
            for d in node.decorator_list:
                if isinstance(d, ast.Call):
                    for kw in d.keywords:
                        all_ids(kw)
            if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef):
                for arg in [*node.args.args, *node.args.kwonlyargs]:
                    if arg.annotation is not None:
                        all_ids(arg.annotation)
                if node.returns is not None:
                    all_ids(node.returns)
        elif isinstance(node, ast.AnnAssign):
            all_ids(node.annotation)
        elif (
            isinstance(node, ast.Assign)
            and isinstance(node.value, ast.Subscript)
            and isinstance(node.value.value, ast.Name)
            and node.value.value.id == "Literal"
        ):
            all_ids(node.value)
        elif isinstance(node, ast.Compare) and any(
            isinstance(x, ast.Attribute) and x.attr == "platform" for x in ast.walk(node)
        ):
            all_ids(node)
    return ids


def _sites(tree: ast.AST) -> list[tuple[int, str]]:
    doc = _docstring_ids(tree) | _excluded_ids(tree)
    out: list[tuple[int, str]] = []
    for i, node in enumerate(ast.walk(tree)):
        if id(node) in doc:
            continue
        if isinstance(node, ast.Compare):
            for j, op in enumerate(node.ops):
                if type(op) in SWAP:
                    out.append((i, f"cmp{j}"))
        elif isinstance(node, ast.BoolOp):
            out.append((i, "boolop"))
        elif isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
            out.append((i, "not"))
        elif isinstance(node, ast.Constant) and id(node) not in doc:
            if isinstance(node.value, bool):
                out.append((i, "bool"))
            elif isinstance(node.value, int | float):
                out.append((i, "num"))
            elif isinstance(node.value, str) and node.value:
                out.append((i, "str"))
        elif isinstance(node, ast.Return) and node.value is not None:
            out.append((i, "return"))
    return out


def _mutate(src: str, site: tuple[int, str]) -> tuple[str, int] | None:
    tree = ast.parse(src)
    idx, kind = site
    for i, node in enumerate(ast.walk(tree)):
        if i != idx:
            continue
        if kind.startswith("cmp"):
            j = int(kind[3:])
            node.ops[j] = SWAP[type(node.ops[j])]()  # type: ignore[attr-defined]
        elif kind == "boolop":
            node.op = ast.Or() if isinstance(node.op, ast.And) else ast.And()  # type: ignore[attr-defined]
        elif kind == "not":
            node.op = ast.UAdd()  # type: ignore[attr-defined]  # +x keeps truthiness of x -> removes "not"
        elif kind == "bool":
            node.value = not node.value  # type: ignore[attr-defined]
        elif kind == "num":
            node.value = node.value + 1  # type: ignore[attr-defined]
        elif kind == "str":
            node.value = "XX" + node.value  # type: ignore[attr-defined]
        elif kind == "return":
            node.value = ast.Constant(None)  # type: ignore[attr-defined]
        line = getattr(node, "lineno", 0)
        try:
            return ast.unparse(ast.fix_missing_locations(tree)), line
        except Exception:
            return None
    return None


def _verified_import_failure(
    target: Path, original: str, env: dict[str, str], timeout: int, collections: list[str]
) -> dict[str, Any] | None:
    """Do not classify generic collection errors, missing packages or OS failures as detected mutations."""
    root = Path(env["PYTHONPATH"])
    relative = target.relative_to(root).as_posix()
    args = [sys.executable, "-B", "-P", str(CHILD), "--probe", relative]

    def probe() -> dict[str, Any]:
        result = root / "probe.json"
        result.unlink(missing_ok=True)
        if _run_process(args, ROOT, env, timeout) or not result.exists():
            return {}
        return dict(json.loads(result.read_text(encoding="utf-8")))

    mutated_lines = target.read_text(encoding="utf-8").splitlines()
    original_lines = ast.unparse(ast.parse(original)).splitlines()
    broken = probe()
    if broken.get("status") != "broken":
        return None
    line = broken["trace_line"]
    if not line or line > len(original_lines) or original_lines[line - 1] == mutated_lines[line - 1]:
        return None
    frame = re.compile(rf"{re.escape(target.name)}:{line}\b")
    if not all(frame.search(message) and broken["exception"] in message for message in collections):
        return None
    target.write_text(original, encoding="utf-8")
    if probe().get("status") != "imported":
        return None
    return {"status": "import-killed", "exception": broken["exception"], "trace_line": line, "original": "imported"}


def _suite(
    tmp: Path,
    pkg: str,
    tests: list[str],
    timeout: int,
    label: str,
    baseline: str | None = None,
    target: Path | None = None,
    original: str = "",
) -> dict[str, Any]:
    env = {k: v for k, v in os.environ.items() if not k.startswith(("OPAGENT_TC_", "COV_CORE_"))}
    for key in ("PYTEST_ADDOPTS", "PYTEST_CURRENT_TEST", "COVERAGE_PROCESS_START"):
        env.pop(key, None)
    env.update(
        PYTHONPATH=str(tmp),
        PYTHONSAFEPATH="1",
        PYTHONDONTWRITEBYTECODE="1",
        OPAGENT_HYPOTHESIS_PROFILE="ci",
        HYPOTHESIS_STORAGE_DIRECTORY=str(tmp / ".hypothesis"),
        OPAGENT_TC_RESULTS=str(tmp / "tc.json"),
    )
    try:
        rc = _run_process([sys.executable, "-B", "-P", str(CHILD), pkg, *tests], ROOT, env, timeout)
    except subprocess.TimeoutExpired as exc:
        if baseline is not None:
            return {"status": "timeout"}
        raise RuntimeError(f"{label}: timed out after {timeout}s, no score") from exc
    report = tmp / "status.json"
    result = json.loads(report.read_text(encoding="utf-8")) if report.is_file() else {}
    collections = result.pop("collection_errors", [])
    valid = not collections and result.get("calls", 0) > 0 and result.get("inventory") and result["errors"] == 0
    if valid and (baseline is None or result["inventory"] == baseline):
        if rc == 0 and not result["failed_calls"]:
            return {**result, "status": "baseline" if baseline is None else "survived"}
        if baseline is not None and rc == 1 and result["failed_calls"]:
            return {**result, "status": "timeout" if result.get("timed_out") else "killed"}
    log = tmp / "pytest.log"
    tail = log.read_text(encoding="utf-8", errors="replace")[-1800:] if log.is_file() else "child did not start"
    if target and baseline and rc in (1, 2) and collections and not result.get("calls") and not result.get("errors"):
        try:
            if verified := _verified_import_failure(target, original, env, timeout, collections):
                return verified
        except subprocess.TimeoutExpired:
            return {"status": "timeout"}
    raise RuntimeError(f"{label}: invalid pytest run (exit {rc}), no score\n{tail}")


def run(files: list[str], workers: int = 4, timeout: int = 300) -> tuple[float, list[str]]:
    folder = ROOT / ".opagent-dev" / "mutation"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{time.strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:12]}.jsonl"
    print(f"mutation report {path.relative_to(ROOT)}", flush=True)
    with path.open("x", encoding="utf-8") as report:
        try:
            return _score(files, workers, timeout, report)
        except Exception as exc:
            _record(report, "error", reason=str(exc).splitlines()[0] if str(exc) else type(exc).__name__)
            raise


def _record(stream: TextIO, kind: str, **fields: Any) -> None:
    print(json.dumps({"type": kind, **fields}, ensure_ascii=False), file=stream, flush=True)


def _score(files: list[str], workers: int, timeout: int, report: TextIO) -> tuple[float, list[str]]:
    counts: Counter[str] = Counter()
    survivors: list[str] = []
    equivalents: set[str] = set()
    reviewed: dict[str, str] = {}
    eq_file = ROOT / "mutmut-equivalents.txt"
    if eq_file.exists():
        for record in eq_file.read_text(encoding="utf-8").splitlines():
            key, _, source = record.strip().partition("  # ")
            if key and not key.startswith("#"):
                reviewed[key] = source.strip()
    jobs = []
    baseline: dict[str, str] = {}
    started = time.monotonic()
    ignore = shutil.ignore_patterns("__pycache__", "*.py[co]")
    for f in dict.fromkeys(path.replace("\\", "/") for path in files):
        prefix = next(p for p in PACKAGES if f.startswith(p))
        pkg_dir, pkg_name, tests = PACKAGES[prefix]
        if ".." in Path(f).parts:
            raise ValueError(f"invalid mutation target: {f}")
        if pkg_name not in baseline:
            with tempfile.TemporaryDirectory(prefix="mut-base-") as root:
                tmp = Path(root).resolve()
                shutil.copytree(ROOT / pkg_dir, tmp / pkg_name, ignore=ignore)
                t0 = time.monotonic()
                evidence = _suite(tmp, pkg_name, tests, timeout, f"{pkg_name} baseline")
                baseline[pkg_name] = evidence["inventory"]
                seconds = round(time.monotonic() - t0, 2)
                _record(report, "baseline", package=pkg_name, seconds=seconds, **evidence)
                print(f"mutation baseline {pkg_name} passed {evidence['calls']} calls in {seconds:.1f}s", flush=True)
        src = (ROOT / f).read_text(encoding="utf-8")
        lines = src.splitlines()
        for key, expected in reviewed.items():
            if not key.startswith(f + ":"):
                continue
            number = key.rsplit(":", 2)[-2]
            if (
                expected
                and number.isdecimal()
                and 0 < int(number) <= len(lines)
                and lines[int(number) - 1].strip() == expected
            ):
                equivalents.add(key)
            else:
                print(f"mutation stale exclusion (counted): {key}", flush=True)
                _record(report, "stale", id=key)
        tree = ast.parse(src)
        original = ast.unparse(tree)
        for site in _sites(tree):
            m = _mutate(src, site)
            if m is not None and original != m[0]:
                jobs.append((f, pkg_dir, pkg_name, tests, m[0], m[1], site, src))

    def one(job: tuple) -> tuple[str, int, dict[str, Any]]:  # type: ignore[type-arg]
        f, pkg_dir, pkg_name, tests, mutated, line, site, src = job
        label = f"{f}:{line}:{site[1]}"
        start = time.monotonic()
        with tempfile.TemporaryDirectory(prefix="mut-") as root:
            tmp = Path(root).resolve()
            shutil.copytree(ROOT / pkg_dir, tmp / pkg_name, ignore=ignore)
            target = tmp / pkg_name / Path(f).relative_to(pkg_dir)
            target.write_text(mutated, encoding="utf-8")
            outcome = _suite(tmp, pkg_name, tests, timeout, label, baseline[pkg_name], target, src)
            return label, site[0], {**outcome, "seconds": round(time.monotonic() - start, 2)}

    print(f"mutation candidates={len(jobs)} workers={workers}", flush=True)
    _record(report, "start", candidates=len(jobs), workers=workers, timeout_s=timeout)
    ex = ThreadPoolExecutor(workers)
    try:
        for count, result in enumerate(as_completed([ex.submit(one, item) for item in jobs]), 1):
            name, node, outcome = result.result()
            status = outcome["status"]
            excluded = name in equivalents and status != "timeout"
            _record(report, "mutant", id=name, node=node, excluded=excluded, **outcome)
            counts["equivalent" if excluded else status] += 1
            if status == "survived" and not excluded:
                survivors.append(name)
            if status in ("timeout", "import-killed"):
                print(f"mutation {status}: {name}", flush=True)
            if count % 10 == 0 or count == len(jobs):
                elapsed = time.monotonic() - started
                print(
                    f"mutation {count}/{len(jobs)} elapsed={elapsed:.1f}s killed={counts['killed']} "
                    f"import-killed={counts['import-killed']} survived={counts['survived']} "
                    f"timeout={counts['timeout']} excluded={counts['equivalent']}",
                    flush=True,
                )
    finally:
        ex.shutdown(wait=True, cancel_futures=True)
    total = len(jobs) - counts["equivalent"]
    score = (counts["killed"] + counts["import-killed"]) / total if total else 1.0
    _record(
        report,
        "summary",
        score=score,
        total=total,
        killed=counts["killed"],
        import_killed=counts["import-killed"],
        survived=counts["survived"],
        timeout=counts["timeout"],
        excluded=counts["equivalent"],
    )
    return score, sorted(survivors)


if __name__ == "__main__":
    score, surv = run(sys.argv[1:])
    print(f"score={score:.3f}")
    for s in surv:
        print("survived", s)
