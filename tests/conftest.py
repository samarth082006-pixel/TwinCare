import os
import sys
import tempfile
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))
_tmp = tempfile.mkdtemp(prefix="twincare-test-")
os.environ["TWINCARE_DB_PATH"] = str(Path(_tmp) / "test.db")
os.environ["TWINCARE_LLM_ENABLED"] = "false"
os.environ["TWINCARE_DEMO_ON_START"] = "false"
os.environ["TWINCARE_INTEL_OFFLINE"] = "true"
os.environ["TWINCARE_INTEL_REFRESH_MINUTES"] = "0"
