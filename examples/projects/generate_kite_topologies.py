#!/usr/bin/env python3

from pathlib import Path
import argparse
import shutil
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from network_api_baseline import ChipletSystem, mesh
from network_api_baseline.config import OUTPUT_ROOT


# Maintained KITE single-2n-mesh directory placements, derived from the
# existing repo examples under output/kite_n{n}_single_2n_mesh.
KITE_DIR_ROUTERS = {
    3: ["R0", "R1", "R2", "R3", "R5", "R11", "R17", "R23", "R35", "R34", "R33", "R32", "R30", "R24", "R18", "R12"],
    4: ["R0", "R1", "R3", "R5", "R7", "R15", "R31", "R47", "R63", "R62", "R60", "R58", "R56", "R48", "R32", "R16"],
    5: ["R0", "R1", "R2", "R3", "R4", "R5", "R6", "R7", "R9", "R19", "R29", "R39", "R49", "R59", "R69", "R79", "R99", "R98", "R97", "R96", "R95", "R94", "R93", "R92", "R90", "R80", "R70", "R60", "R50", "R40", "R30", "R20"],
    6: ["R0", "R1", "R2", "R4", "R5", "R6", "R8", "R9", "R11", "R23", "R35", "R47", "R59", "R71", "R83", "R95", "R107", "R119", "R143", "R142", "R141", "R139", "R138", "R137", "R135", "R134", "R132", "R120", "R108", "R96", "R84", "R72"],
}


def _router_ids(size: int):
    return [f"R{index}" for index in range(size * size)]


def _perimeter_router_ids(size: int):
    top = [f"R{x}" for x in range(size)]
    right = [f"R{y * size + (size - 1)}" for y in range(1, size)]
    bottom = [f"R{(size - 1) * size + x}" for x in range(size - 2, -1, -1)]
    left = [f"R{y * size}" for y in range(size - 2, 0, -1)]
    return top + right + bottom + left


def _terminal_metadata(kite_role: str, terminal_profile: str):
    return {
        "kite_role": kite_role,
        "terminal_kind": "source_sink",
        "terminal_profile": terminal_profile,
    }


def build_kite_single_2n_mesh(n: int, project_name: str) -> Path:
    if n not in KITE_DIR_ROUTERS:
        raise ValueError(
            f"Unsupported KITE size n={n}. Supported maintained sizes: {sorted(KITE_DIR_ROUTERS)}."
        )

    size = 2 * n
    out_dir = OUTPUT_ROOT / project_name
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True)

    project = ChipletSystem(
        name=project_name,
        backend="garnet",
        integration_mode="standalone",
        default_link_latency=2,
        default_router_latency=1,
        default_bandwidth=32,
        routing_algorithm="weight-based",
        vcs_per_vnet=4,
        ni_flit_size=16,
        metadata={
            "topology_family": "kite",
            "n": n,
        },
    )

    project.create_chiplet(
        "A",
        mesh(size, size, latency=2, bandwidth=32),
        role="chiplet",
    )

    project.attach_endpoint(
        "A",
        "l1_A",
        _router_ids(size),
        endpoint_type="l1",
        metadata=_terminal_metadata("compute_source", "l1_like"),
    )
    project.attach_endpoint(
        "A",
        "dir_A",
        KITE_DIR_ROUTERS[n],
        endpoint_type="dir",
        metadata=_terminal_metadata("distributed_home", "dir_like"),
    )
    project.attach_endpoint(
        "A",
        "l2_A",
        _perimeter_router_ids(size),
        endpoint_type="l2",
        metadata=_terminal_metadata("distributed_l2", "l2_like"),
    )

    project.validate()
    project.save(out_dir / "project.json")
    project.write_gem5_python(out_dir / "generated_network.py")
    project.write_visualization_topology_json(out_dir / "visualization_topology.json")
    return out_dir


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--n", type=int, default=4)
    parser.add_argument(
        "--name",
        default="",
        help="Optional output project name. Defaults to kite_n{n}_single_2n_mesh_builder.",
    )
    args = parser.parse_args()

    project_name = args.name or f"kite_n{args.n}_single_2n_mesh_builder"
    out_dir = build_kite_single_2n_mesh(args.n, project_name)
    print(f"Saved KITE mesh project to {out_dir}")


if __name__ == "__main__":
    main()
