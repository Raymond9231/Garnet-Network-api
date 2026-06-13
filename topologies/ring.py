from network_api_baseline.core.common import default_metadata
from network_api_baseline.core.template import create_template
from network_api_baseline.core.types import LinkSpec


def ring(nodes: int, *, latency: int = 1, bandwidth: int = 1):
    if nodes < 2:
        raise ValueError("Ring topology requires at least 2 routers.")
    routers = [f"R{index}" for index in range(nodes)]
    links = []
    edge_count = 1 if nodes == 2 else nodes
    for index in range(edge_count):
        links.append(
            LinkSpec(
                src=routers[index],
                dst=routers[(index + 1) % nodes],
                latency=latency,
                bandwidth=bandwidth,
                bidirectional=True,
                weight=1,
                link_type="ring",
                metadata=default_metadata(),
            )
        )
    return create_template(
        name=f"ring_{nodes}",
        routers=routers,
        links=links,
        metadata={"family": "ring"},
    )
