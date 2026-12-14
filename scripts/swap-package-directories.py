#!/usr/bin/env python3
"""Atomically exchange a staged package and its live directory on macOS; no unsafe fallback."""
import ctypes
import os
import sys

if sys.platform != "darwin":
    raise SystemExit("Atomic Vibes package promotion requires macOS renamex_np")

libc = ctypes.CDLL(None, use_errno=True)
swap = libc.renamex_np
swap.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
swap.restype = ctypes.c_int
if swap(os.fsencode(sys.argv[1]), os.fsencode(sys.argv[2]), 0x00000002) != 0:  # RENAME_SWAP
    error = ctypes.get_errno()
    raise OSError(error, os.strerror(error))
