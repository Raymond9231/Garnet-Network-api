from network_api_baseline.core.common import default_metadata
from network_api_baseline.core.template import create_template
from network_api_baseline.core.types import LinkSpec


def line(nodes: int, *, latency: int = 1, bandwidth: int = 1):
    if nodes < 2:
        raise ValueError("Line topology requires at least 2 routers.")
    routers = [f"R{index}" for index in range(nodes)]
    links = []
    for index in range(nodes - 1):
        links.append(
            LinkSpec(
                src=routers[index],
                dst=routers[index + 1],
                latency=latency,
                bandwidth=bandwidth,
                bidirectional=True,
                weight=1,
                link_type="line",
                metadata=default_metadata(),
            )
        )
    return create_template(
        name=f"line_{nodes}",
        routers=routers,
        links=links,
        metadata={"family": "line"},
    )

