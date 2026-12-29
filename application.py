"""Source and PyInstaller entry point for Contrast Studio."""
import json
import multiprocessing
import sys


if __name__ == "__main__":
    multiprocessing.freeze_support()
    from contrast_studio.clients.launcher import main

    configure = getattr(sys.stdout, "reconfigure", None)
    if callable(configure):
        configure(encoding="utf-8")
    try:
        main()
    except (ValueError, KeyError, TypeError, OSError, RuntimeError) as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False))
        sys.exit(1)
