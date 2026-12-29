"""Shared editing engine and command API for Contrast Studio."""
from pathlib import Path

# PyInstaller mirrors this package beneath the runtime resource directory.
ROOT = Path(__file__).resolve().parents[1]
