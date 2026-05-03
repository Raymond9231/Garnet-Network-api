#!/usr/bin/env python3

import argparse
import importlib.util
import os
import runpy
import sys
from pathlib import Path

# When this file is executed directly by gem5, Python needs the gem5 repo root
# on sys.path so `import network_api_baseline...` resolves correctly.
sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from network_api_baseline.gem5.runtime.common import (
    HELLO_BINARY,
    SE_SCRIPT,
    finalize_imports,
    prepare_imports,
)


def load_network(config_path: str):
    path = Path(config_path).resolve()
    spec = importlib.util.spec_from_file_location("network_api_exported_cli", path)
    if spec is None or spec.loader is None:
        raise ValueError(f"Could not load exported network file: {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    if not hasattr(module, "network"):
        raise ValueError(f"Exported file does not define 'network': {path}")
    return module.network


def infer_controller_counts(network):
    l1 = 0
    l2 = 0
    dirs = 0
    for endpoint in network.endpoints.values():
        endpoint_id = endpoint.id.lower()
        if endpoint_id.startswith("l1"):
            l1 += 1
        elif endpoint_id.startswith("l2"):
            l2 += 1
        elif endpoint_id.startswith(("dir", "mem")) or endpoint.endpoint_type == "memory":
            dirs += 1
    return {
        "--num-cpus": max(l1, 1),
        "--num-l2caches": max(l2, 1),
        "--num-dirs": max(dirs, 1),
    }


def add_missing_arg(args_list, key, value):
    if key not in args_list:
        args_list.extend([key, str(value)])


def main():
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--network-config", required=True)
    args, remaining = parser.parse_known_args()
    os.environ["NETWORK_API_EXPORT_PATH"] = str(Path(args.network_config).resolve())
    network = load_network(args.network_config)
    inferred = infer_controller_counts(network)
    prepare_imports()
    __import__("topologies.ExportedNetwork")
    finalize_imports()
    for key, value in inferred.items():
        add_missing_arg(remaining, key, value)
    if "--cmd" not in remaining:
        remaining.extend(["--cmd", str(HELLO_BINARY)])

    default_args = [
        str(SE_SCRIPT),
        "--ruby",
        "--network={}".format(network.backend),
        "--topology=ExportedNetwork",
        "--cpu-type=TimingSimpleCPU",
    ]
    sys.argv = default_args + remaining
    runpy.run_path(str(SE_SCRIPT), run_name="__main__")


if __name__ in ("__main__", "__m5_main__"):
    main()
