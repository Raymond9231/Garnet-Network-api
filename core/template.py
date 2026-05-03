from typing import Iterable, List

from .common import default_metadata
from .types import LinkSpec, TopologyTemplate


def create_template(
    name: str,
    routers: Iterable[str],
    links: List[LinkSpec],
    metadata=None,
) -> TopologyTemplate:
    router_list = list(routers)
    router_set = set(router_list)
    if len(router_list) != len(router_set):
        raise ValueError(f"Template '{name}' has duplicate router ids.")
    for link in links:
        if link.src not in router_set or link.dst not in router_set:
            raise ValueError(
                f"Template '{name}' link '{link.src}->{link.dst}' must connect "
                "only routers defined by the template."
            )
    return TopologyTemplate(
        name=name,
        routers=router_list,
        links=links,
        metadata=default_metadata(metadata),
    )
