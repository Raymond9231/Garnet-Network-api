from pathlib import Path

from network_api_baseline.config import GEM5_CONFIGS_DIR, GEM5_ROOT, RUNTIME_TOPOLOGY_ROOT

ROOT = GEM5_ROOT
RUNTIME_ROOT = Path(__file__).resolve().parent
TOPOLOGY_ROOT = RUNTIME_TOPOLOGY_ROOT
SE_SCRIPT = ROOT / "configs" / "example" / "se.py"
HELLO_BINARY = (
    ROOT / "tests" / "test-progs" / "hello" / "bin" / "x86" / "linux" / "hello"
)
CONFIGS_ROOT = GEM5_CONFIGS_DIR
CONFIGS_EXAMPLE_ROOT = CONFIGS_ROOT / "example"


def prepare_imports():
    import sys

    sys.path.insert(0, str(TOPOLOGY_ROOT.parent))
    sys.path.insert(0, str(ROOT))


def finalize_imports():
    import sys

    sys.path.insert(0, str(CONFIGS_ROOT))
    sys.path.insert(0, str(CONFIGS_EXAMPLE_ROOT))
