"""Own exactly one mutation's process tree, including chaos-test grandchildren."""

from __future__ import annotations

import contextlib
import os
import signal
import subprocess
import sys
import time
from pathlib import Path


def run_process(args: list[str], cwd: Path, env: dict[str, str], timeout: float) -> int:
    if sys.platform == "win32":
        return _windows(args, cwd, env, timeout)

    with subprocess.Popen(
        args,
        cwd=cwd,
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    ) as proc:
        try:
            return proc.wait(timeout=timeout)
        finally:
            # The session leader may already have exited with test children still running.
            with contextlib.suppress(ProcessLookupError):
                os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()


if sys.platform == "win32":
    import _winapi
    import ctypes as ct
    from ctypes import wintypes as wt

    # Create the launcher suspended. Even a virtualenv redirector could start the real Python
    # before a Popen-followed-by-assign sequence reached AssignProcessToJobObject.
    CREATE_SUSPENDED = 0x00000004
    KILL_ON_JOB_CLOSE = 0x00002000

    class _Limits(ct.Structure):
        # JOBOBJECT_EXTENDED_LIMIT_INFORMATION, including BasicLimitInformation and IO_COUNTERS.
        _fields_ = [
            ("user_time", ct.c_int64 * 2),
            ("flags", wt.DWORD),
            ("working_set", ct.c_size_t * 2),
            ("active_limit", wt.DWORD),
            ("affinity", ct.c_size_t),
            ("classes", wt.DWORD * 2),
            ("io", ct.c_uint64 * 6),
            ("memory_limits", ct.c_size_t * 4),
        ]

    class _Accounting(ct.Structure):
        _fields_ = [
            ("times", ct.c_int64 * 4),
            ("faults", wt.DWORD),
            ("total", wt.DWORD),
            ("active", wt.DWORD),
            ("terminated", wt.DWORD),
        ]

    _kernel = ct.WinDLL("kernel32", use_last_error=True)
    _create = _kernel.CreateJobObjectW
    _create.restype = wt.HANDLE
    _create.argtypes = [wt.LPVOID, wt.LPCWSTR]
    _limits = _kernel.SetInformationJobObject
    _limits.argtypes = [wt.HANDLE, ct.c_int, wt.LPVOID, wt.DWORD]
    _query = _kernel.QueryInformationJobObject
    _query.argtypes = [wt.HANDLE, ct.c_int, wt.LPVOID, wt.DWORD, wt.LPVOID]
    _assign = _kernel.AssignProcessToJobObject
    _assign.argtypes = [wt.HANDLE, wt.HANDLE]
    _resume = _kernel.ResumeThread
    _resume.argtypes = [wt.HANDLE]
    _terminate = _kernel.TerminateJobObject
    _terminate.argtypes = [wt.HANDLE, wt.UINT]

    def _drain(job: int) -> None:
        if not _terminate(job, 1):
            raise ct.WinError(ct.get_last_error())
        end = time.monotonic() + 5
        info = _Accounting()
        while True:
            if not _query(job, 1, ct.byref(info), ct.sizeof(info), None):  # JobObjectBasicAccountingInformation
                raise ct.WinError(ct.get_last_error())
            if info.active == 0:
                return
            if time.monotonic() >= end:
                raise RuntimeError("could not reap mutation test descendants")
            time.sleep(0.01)

    def _windows(args: list[str], cwd: Path, env: dict[str, str], timeout: float) -> int:
        with contextlib.ExitStack() as stack:
            job = _create(None, None)
            if not job:
                raise ct.WinError(ct.get_last_error())
            stack.callback(_winapi.CloseHandle, job)
            limits = _Limits(flags=KILL_ON_JOB_CLOSE)
            if not _limits(job, 9, ct.byref(limits), ct.sizeof(limits)):  # JobObjectExtendedLimitInformation
                raise ct.WinError(ct.get_last_error())
            proc, thread, _, _ = _winapi.CreateProcess(
                args[0],
                subprocess.list2cmdline(args),
                None,
                None,
                False,
                CREATE_SUSPENDED | _winapi.CREATE_NO_WINDOW,
                env,
                str(cwd),
                subprocess.STARTUPINFO(),
            )
            stack.callback(_winapi.CloseHandle, proc)
            stack.callback(_winapi.CloseHandle, thread)
            if not _assign(job, proc):
                error = ct.WinError(ct.get_last_error())
                _winapi.TerminateProcess(proc, 1)  # still suspended, never had a chance to create a child
                _winapi.WaitForSingleObject(proc, 5000)
                raise error
            stack.callback(_drain, job)
            if _resume(thread) == -1:
                raise ct.WinError(ct.get_last_error())
            if _winapi.WaitForSingleObject(proc, int(timeout * 1000)) == _winapi.WAIT_TIMEOUT:
                raise subprocess.TimeoutExpired(args, timeout)
            return int(_winapi.GetExitCodeProcess(proc))
