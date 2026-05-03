from network_api_baseline.core.common import default_metadata
from network_api_baseline.core.template import create_template
from network_api_baseline.core.types import LinkSpec


def star(nodes: int, *, latency: int = 1, bandwidth: int = 1):
    if nodes < 2:
        raise ValueError("Star topology requires at least 2 routers.")
    routers = [f"R{index}" for index in range(nodes)]
    hub = routers[-1]
    links = []
    for router_id in routers[:-1]:
        links.append(
            LinkSpec(
                src=router_id,
                dst=hub,
                latency=latency,
                bandwidth=bandwidth,
                bidirectional=True,
                weight=1,
                link_type="star",
                metadata=default_metadata(),
            )
        )
    return create_template(
        name=f"star_{nodes}",
        routers=routers,
        links=links,
        metadata={"family": "star"},
    )

