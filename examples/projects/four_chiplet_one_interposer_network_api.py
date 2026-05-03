#!/usr/bin/env python3

from pathlib import Path
import shutil
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from network_api_baseline import ChipletSystem, mesh
from network_api_baseline.config import OUTPUT_ROOT


OUT = OUTPUT_ROOT / "four_chiplet_one_interposer_network_api"


def connect_bundle(project, left_name, left_routers, right_name, right_routers):
    for left_router, right_router in zip(left_routers, right_routers):
        project.connect_chiplets(
            left_name,
            left_router,
            right_name,
            right_router,
            latency=1,
            bandwidth=32,
        )


def build_project():
    project = ChipletSystem(
        name="four_chiplet_one_interposer_network_api",
        backend="simple",
        integration_mode="ruby",
        default_link_latency=2,
        default_router_latency=1,
        default_bandwidth=32,
        routing_algorithm="weight-based",
    )

    # Four chiplets, each using the same 2x4 mesh template.
    for name in ("A", "B", "C", "D"):
        project.create_chiplet(
            name,
            mesh(2, 4, latency=2, bandwidth=32),
            role="chiplet",
        )
        project.attach_endpoint(
            name,
            "l1",
            [f"R{i}" for i in range(8)],
            endpoint_type="l1",
        )

    # Interposer is just another network group with a different role.
    project.create_chiplet(
        "I",
        mesh(4, 4, latency=2, bandwidth=64),
        role="interposer",
    )

    # Vertical placement metadata for the high-level stack view.
    project.create_stack("left_stack", ["B", "A"])
    project.create_stack("right_stack", ["D", "C"])

    # Minimal API-required non-L1 endpoints.
    project.attach_endpoint("A", "l2", "R0", endpoint_type="l2")
    project.attach_endpoint("D", "dir", "R7", endpoint_type="dir")

    # Structure:
    #   A -- B -- I
    #   C -- D -- I
    connect_bundle(project, "A", ("R4", "R5", "R6", "R7"), "B", ("R0", "R1", "R2", "R3"))
    connect_bundle(project, "B", ("R4", "R5", "R6", "R7"), "I", ("R0", "R1", "R2", "R3"))
    connect_bundle(project, "C", ("R4", "R5", "R6", "R7"), "D", ("R0", "R1", "R2", "R3"))
    connect_bundle(project, "D", ("R4", "R5", "R6", "R7"), "I", ("R12", "R13", "R14", "R15"))

    return project


def main():
    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir(parents=True)

    project = build_project()
    project.validate()
    project.save(OUT / "project.json")
    project.write_gem5_python(OUT / "generated_network.py")
    project.write_visualization_topology_json(OUT / "visualization_topology.json")

    flat = project.to_flat_network()
    print(f"Saved project to {OUT}")
    print(f"Routers: {len(flat.routers)}")
    print(f"Endpoints: {len(flat.endpoints)}")
    print(f"Stacks: {project.stacks}")
    print("Networks:", ", ".join(project.chiplets.keys()))


if __name__ == "__main__":
    main()
