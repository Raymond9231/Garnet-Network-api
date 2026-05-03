import math
from typing import Optional

from .model import Network


def Ring(
    num_endpoints: int,
    link_latency: int = 1,
    router_latency: int = 1,
    bandwidth: int = 1,
    attach_endpoints: bool = True,
    name: str = "ring",
) -> Network:
    if num_endpoints < 2:
        raise ValueError("Ring requires at least 2 endpoints.")
    network = Network(
        name=name,
        default_link_latency=link_latency,
        default_router_latency=router_latency,
        default_bandwidth=bandwidth,
        metadata={"topology": "ring"},
    )
    for index in range(num_endpoints):
        network.add_router(f"r{index}")
    for index in range(num_endpoints):
        next_index = (index + 1) % num_endpoints
        network.connect(
            f"r{index}",
            f"r{next_index}",
            bidirectional=True,
            link_type="ring",
        )
    if attach_endpoints:
        for index in range(num_endpoints):
            endpoint_id = f"ep{index}"
            network.add_endpoint(endpoint_id, endpoint_type="generic")
            network.attach(endpoint_id, f"r{index}")
    network.validate()
    return network


def Line(
    num_endpoints: int,
    link_latency: int = 1,
    router_latency: int = 1,
    bandwidth: int = 1,
    attach_endpoints: bool = True,
    name: str = "line",
) -> Network:
    if num_endpoints < 2:
        raise ValueError("Line requires at least 2 endpoints.")
    network = Network(
        name=name,
        default_link_latency=link_latency,
        default_router_latency=router_latency,
        default_bandwidth=bandwidth,
        metadata={"topology": "line"},
    )
    for index in range(num_endpoints):
        network.add_router(f"r{index}")
    for index in range(num_endpoints - 1):
        network.connect(
            f"r{index}",
            f"r{index + 1}",
            bidirectional=True,
            link_type="line",
        )
    if attach_endpoints:
        for index in range(num_endpoints):
            endpoint_id = f"ep{index}"
            network.add_endpoint(endpoint_id, endpoint_type="generic")
            network.attach(endpoint_id, f"r{index}")
    network.validate()
    return network


def Mesh(
    num_endpoints: int,
    rows: int,
    cols: Optional[int] = None,
    link_latency: int = 1,
    router_latency: int = 1,
    bandwidth: int = 1,
    attach_endpoints: bool = True,
    name: str = "mesh",
) -> Network:
    if rows < 1:
        raise ValueError("rows must be >= 1.")
    if num_endpoints < 1:
        raise ValueError("num_endpoints must be >= 1.")
    if cols is None:
        cols = int(math.ceil(num_endpoints / float(rows)))
    if cols < 1:
        raise ValueError("cols must be >= 1.")
    if rows * cols < num_endpoints:
        raise ValueError("rows * cols must cover all endpoints.")

    network = Network(
        name=name,
        default_link_latency=link_latency,
        default_router_latency=router_latency,
        default_bandwidth=bandwidth,
        metadata={"topology": "mesh", "rows": rows, "cols": cols},
    )

    for row in range(rows):
        for col in range(cols):
            router_index = row * cols + col
            if router_index >= num_endpoints:
                break
            network.add_router(
                f"r{router_index}",
                position={"x": float(col), "y": float(row)},
            )

    for row in range(rows):
        for col in range(cols):
            router_index = row * cols + col
            if router_index >= num_endpoints:
                continue

            if col + 1 < cols:
                right_index = row * cols + (col + 1)
                if right_index < num_endpoints:
                    network.connect(
                        f"r{router_index}",
                        f"r{right_index}",
                        bidirectional=True,
                        link_type="mesh-horizontal",
                        direction="East",
                    )

            if row + 1 < rows:
                down_index = (row + 1) * cols + col
                if down_index < num_endpoints:
                    network.connect(
                        f"r{router_index}",
                        f"r{down_index}",
                        bidirectional=True,
                        link_type="mesh-vertical",
                        direction="South",
                    )

    if attach_endpoints:
        for index in range(num_endpoints):
            endpoint_id = f"ep{index}"
            network.add_endpoint(endpoint_id, endpoint_type="generic")
            network.attach(endpoint_id, f"r{index}")

    network.validate()
    return network
