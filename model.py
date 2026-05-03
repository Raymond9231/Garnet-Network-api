from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Tuple, Union


CARDINAL_DIRECTIONS = ("North", "East", "South", "West")


def _opposite_direction(direction: str) -> str:
    mapping = {
        "North": "South",
        "South": "North",
        "East": "West",
        "West": "East",
    }
    return mapping.get(direction, "")


def _direction_pair(
    direction: Optional[Union[str, Sequence[str]]],
    src_outport: Optional[str],
    dst_inport: Optional[str],
) -> Tuple[str, str]:
    if direction is not None:
        if isinstance(direction, str):
            src_outport = src_outport or direction
            dst_inport = dst_inport or _opposite_direction(direction)
        elif isinstance(direction, (list, tuple)) and len(direction) == 2:
            src_outport = src_outport or str(direction[0])
            dst_inport = dst_inport or str(direction[1])
        else:
            raise ValueError(
                "direction must be either a string or a two-item sequence."
            )
    return src_outport or "", dst_inport or ""


def _default_metadata(metadata: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    merged = {"name-tags": "", "Transparency": True}
    if metadata:
        merged.update(metadata)
    return merged


@dataclass
class Router:
    id: str
    latency: Optional[int] = None
    position: Optional[Dict[str, float]] = None
    metadata: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "latency": self.latency,
            "position": self.position,
            "metadata": self.metadata,
        }


@dataclass
class Endpoint:
    id: str
    endpoint_type: str = "generic"
    attach_to: Optional[str] = None
    metadata: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "endpoint_type": self.endpoint_type,
            "attach_to": self.attach_to,
            "metadata": self.metadata,
        }


@dataclass
class Link:
    src: str
    dst: str
    latency: Optional[int] = None
    bandwidth: Optional[int] = None
    bidirectional: bool = False
    weight: int = 1
    link_type: Optional[str] = None
    src_outport: str = ""
    dst_inport: str = ""
    metadata: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "src": self.src,
            "dst": self.dst,
            "latency": self.latency,
            "bandwidth": self.bandwidth,
            "bidirectional": self.bidirectional,
            "weight": self.weight,
            "link_type": self.link_type,
            "src_outport": self.src_outport,
            "dst_inport": self.dst_inport,
            "metadata": self.metadata,
        }


class Network:
    def __init__(
        self,
        name: str,
        backend: str = "simple",
        integration_mode: str = "ruby",
        direction_policy: str = "auto",
        default_link_latency: int = 2,
        default_router_latency: int = 1,
        default_bandwidth: int = 32,
        routing_algorithm: Optional[str] = "weight-based",
        vcs_per_vnet: int = 4,
        ni_flit_size: int = 16,
        garnet_flit_trace_enable: bool = False,
        garnet_flit_trace_filename: str = "garnet_flit_trace.log",
        metadata: Optional[Dict[str, Any]] = None,
    ) -> None:
        self.name = name
        self.backend = backend
        self.integration_mode = integration_mode
        self.direction_policy = direction_policy
        self.default_link_latency = default_link_latency
        self.default_router_latency = default_router_latency
        self.default_bandwidth = default_bandwidth
        self.routing_algorithm = routing_algorithm
        self.vcs_per_vnet = vcs_per_vnet
        self.ni_flit_size = ni_flit_size
        self.garnet_flit_trace_enable = garnet_flit_trace_enable
        self.garnet_flit_trace_filename = garnet_flit_trace_filename
        self.metadata = _default_metadata(metadata)
        self.routers: Dict[str, Router] = {}
        self.endpoints: Dict[str, Endpoint] = {}
        self.links: List[Link] = []

    def add_router(
        self,
        router_id: str,
        latency: Optional[int] = None,
        position: Optional[Dict[str, float]] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> Router:
        if router_id in self.routers or router_id in self.endpoints:
            raise ValueError(f"Duplicate node id '{router_id}'.")
        router = Router(
            id=router_id,
            latency=latency if latency is not None else self.default_router_latency,
            position=position,
            metadata=_default_metadata(metadata),
        )
        self.routers[router_id] = router
        return router

    def add(
        self,
        node_id: str,
        kind: str = "router",
        latency: Optional[int] = None,
        position: Optional[Dict[str, float]] = None,
        endpoint_type: str = "generic",
        attach_to: Optional[str] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ):
        if kind == "router":
            return self.add_router(
                router_id=node_id,
                latency=latency,
                position=position,
                metadata=metadata,
            )
        if kind == "endpoint":
            return self.add_endpoint(
                endpoint_id=node_id,
                endpoint_type=endpoint_type,
                attach_to=attach_to,
                metadata=metadata,
            )
        raise ValueError("kind must be either 'router' or 'endpoint'.")

    def add_endpoint(
        self,
        endpoint_id: str,
        endpoint_type: str = "generic",
        attach_to: Optional[str] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> Endpoint:
        if endpoint_id in self.endpoints or endpoint_id in self.routers:
            raise ValueError(f"Duplicate node id '{endpoint_id}'.")
        endpoint = Endpoint(
            id=endpoint_id,
            endpoint_type=endpoint_type,
            attach_to=None,
            metadata=_default_metadata(metadata),
        )
        self.endpoints[endpoint_id] = endpoint
        if attach_to is not None:
            self.attach(endpoint_id, attach_to)
        return endpoint

    def connect(
        self,
        src: str,
        dst: str,
        latency: Optional[int] = None,
        bandwidth: Optional[int] = None,
        bidirectional: bool = False,
        weight: int = 1,
        link_type: Optional[str] = None,
        direction: Optional[Union[str, Sequence[str]]] = None,
        src_outport: Optional[str] = None,
        dst_inport: Optional[str] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> Link:
        self._require_node(src)
        self._require_node(dst)
        if src == dst:
            raise ValueError("Self-links are not allowed.")
        next_src_outport, next_dst_inport = _direction_pair(
            direction, src_outport, dst_inport
        )
        link = Link(
            src=src,
            dst=dst,
            latency=latency if latency is not None else self.default_link_latency,
            bandwidth=(
                bandwidth if bandwidth is not None else self.default_bandwidth
            ),
            bidirectional=bidirectional,
            weight=weight,
            link_type=link_type,
            src_outport=next_src_outport,
            dst_inport=next_dst_inport,
            metadata=_default_metadata(metadata),
        )
        self.links.append(link)
        return link

    def attach_endpoint(
        self,
        endpoint_id: str,
        router_id: Union[str, Sequence[str]],
        endpoint_type: str = "generic",
        start_index: int = 0,
        latency: Optional[int] = None,
        bandwidth: Optional[int] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ):
        if isinstance(router_id, (list, tuple)):
            links = []
            for offset, one_router_id in enumerate(router_id):
                child_endpoint_id = f"{endpoint_id}_{start_index + offset}"
                links.append(
                    self.attach_endpoint(
                        endpoint_id=child_endpoint_id,
                        router_id=one_router_id,
                        endpoint_type=endpoint_type,
                        latency=latency,
                        bandwidth=bandwidth,
                        metadata=metadata,
                    )
                )
            return links

        if endpoint_id not in self.endpoints:
            self.add_endpoint(
                endpoint_id,
                endpoint_type=endpoint_type,
                metadata=metadata,
            )
        if router_id not in self.routers:
            raise ValueError(f"Unknown router '{router_id}'.")
        endpoint = self.endpoints[endpoint_id]
        if endpoint.attach_to is not None:
            raise ValueError(
                f"Endpoint '{endpoint_id}' is already attached to "
                f"'{endpoint.attach_to}'."
            )
        endpoint.attach_to = router_id
        return self.connect(
            endpoint_id,
            router_id,
            latency=latency,
            bandwidth=bandwidth,
            bidirectional=True,
            weight=1,
            link_type="attachment",
            metadata=metadata,
        )

    def attach(
        self,
        endpoint_id: str,
        router_id: Union[str, Sequence[str]],
        endpoint_type: str = "generic",
        start_index: int = 0,
        latency: Optional[int] = None,
        bandwidth: Optional[int] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ):
        return self.attach_endpoint(
            endpoint_id=endpoint_id,
            router_id=router_id,
            endpoint_type=endpoint_type,
            start_index=start_index,
            latency=latency,
            bandwidth=bandwidth,
            metadata=metadata,
        )

    def attach_group(
        self,
        prefix: str,
        router_ids: Sequence[str],
        endpoint_type: str = "generic",
        start_index: int = 0,
        latency: Optional[int] = None,
        bandwidth: Optional[int] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> List[Link]:
        return self.attach_endpoint(
            endpoint_id=prefix,
            router_id=list(router_ids),
            endpoint_type=endpoint_type,
            start_index=start_index,
            latency=latency,
            bandwidth=bandwidth,
            metadata=metadata,
        )

    def validate(self) -> None:
        if self.backend not in ("simple", "garnet"):
            raise ValueError("backend must be either 'simple' or 'garnet'.")
        if self.integration_mode not in ("ruby", "standalone"):
            raise ValueError("integration_mode must be either 'ruby' or 'standalone'.")
        if self.backend == "simple" and self.integration_mode != "ruby":
            raise ValueError("simple backend only supports integration_mode='ruby'.")
        if self.default_link_latency < 1:
            raise ValueError("default_link_latency must be >= 1.")
        if self.default_router_latency < 1:
            raise ValueError("default_router_latency must be >= 1.")
        if self.default_bandwidth < 1:
            raise ValueError("default_bandwidth must be >= 1.")
        if self.vcs_per_vnet < 1:
            raise ValueError("vcs_per_vnet must be >= 1.")
        if self.ni_flit_size < 1:
            raise ValueError("ni_flit_size must be >= 1.")
        if not self.garnet_flit_trace_filename:
            raise ValueError("garnet_flit_trace_filename must not be empty.")

        for router in self.routers.values():
            if router.latency is None or router.latency < 1:
                raise ValueError(f"Router '{router.id}' has invalid latency.")

        attached = {endpoint.id: False for endpoint in self.endpoints.values()}
        for link in self.links:
            self._require_node(link.src)
            self._require_node(link.dst)
            if link.latency is None or link.latency < 1:
                raise ValueError(
                    f"Link '{link.src}->{link.dst}' has invalid latency."
                )
            if link.bandwidth is None or link.bandwidth < 1:
                raise ValueError(
                    f"Link '{link.src}->{link.dst}' has invalid bandwidth."
                )
            if link.weight < 1:
                raise ValueError(
                    f"Link '{link.src}->{link.dst}' has invalid weight."
                )

            src_is_endpoint = link.src in self.endpoints
            dst_is_endpoint = link.dst in self.endpoints
            if src_is_endpoint and dst_is_endpoint:
                raise ValueError(
                    f"Endpoint-to-endpoint links are not allowed: "
                    f"'{link.src}->{link.dst}'."
                )

            if link.link_type == "attachment":
                if not (src_is_endpoint and link.dst in self.routers):
                    raise ValueError(
                        "Attachment links must connect endpoint -> router."
                    )
                endpoint = self.endpoints[link.src]
                if endpoint.attach_to != link.dst:
                    raise ValueError(
                        f"Attachment link for endpoint '{endpoint.id}' does not "
                        "match attach_to."
                    )
                attached[endpoint.id] = True

        for endpoint in self.endpoints.values():
            if endpoint.attach_to is not None and not attached[endpoint.id]:
                raise ValueError(
                    f"Endpoint '{endpoint.id}' declares attach_to='{endpoint.attach_to}'"
                    " but has no attachment link."
                )

    def lower_to(self, lowerer: Any) -> Any:
        if not hasattr(lowerer, "lower"):
            raise TypeError("lowerer must provide a lower(network) method.")
        self.validate()
        return lowerer.lower(self)

    def ensure_link_directions(self, policy: Optional[str] = None) -> None:
        policy = policy or self.direction_policy
        if policy not in {"auto", "balanced"}:
            raise ValueError("direction policy must be 'auto' or 'balanced'.")

        router_loads = {
            router_id: {side: 0 for side in CARDINAL_DIRECTIONS}
            for router_id in self.routers
        }

        for link in self.links:
            if link.link_type == "attachment":
                continue
            if link.src in router_loads and link.src_outport in CARDINAL_DIRECTIONS:
                router_loads[link.src][link.src_outport] += 1
            if link.dst in router_loads and link.dst_inport in CARDINAL_DIRECTIONS:
                router_loads[link.dst][link.dst_inport] += 1

        candidate_links = [
            link
            for link in self.links
            if link.link_type != "attachment"
            and link.src in self.routers
            and link.dst in self.routers
            and (not link.src_outport or not link.dst_inport)
        ]
        candidate_links.sort(
            key=lambda link: (
                0 if "inter" in (link.link_type or "") else 1,
                link.weight,
                link.src,
                link.dst,
            )
        )

        for link in candidate_links:
            src_router = self.routers[link.src]
            dst_router = self.routers[link.dst]
            if link.src_outport and not link.dst_inport:
                link.dst_inport = _opposite_direction(link.src_outport)
            elif link.dst_inport and not link.src_outport:
                link.src_outport = _opposite_direction(link.dst_inport)
            else:
                side = self._assign_direction_for_link(
                    link, src_router, dst_router, router_loads, policy
                )
                link.src_outport = side
                link.dst_inport = _opposite_direction(side)

            if link.src_outport in CARDINAL_DIRECTIONS:
                router_loads[link.src][link.src_outport] += 1
            if link.dst_inport in CARDINAL_DIRECTIONS:
                router_loads[link.dst][link.dst_inport] += 1

    def to_dict(self) -> Dict[str, Any]:
        self.validate()
        return {
            "name": self.name,
            "backend": self.backend,
            "integration_mode": self.integration_mode,
            "direction_policy": self.direction_policy,
            "default_link_latency": self.default_link_latency,
            "default_router_latency": self.default_router_latency,
            "default_bandwidth": self.default_bandwidth,
            "routing_algorithm": self.routing_algorithm,
            "vcs_per_vnet": self.vcs_per_vnet,
            "ni_flit_size": self.ni_flit_size,
            "garnet_flit_trace_enable": self.garnet_flit_trace_enable,
            "garnet_flit_trace_filename": self.garnet_flit_trace_filename,
            "metadata": self.metadata,
            "routers": [router.to_dict() for router in self.routers.values()],
            "endpoints": [
                endpoint.to_dict() for endpoint in self.endpoints.values()
            ],
            "links": [link.to_dict() for link in self.links],
        }

    def _require_node(self, node_id: str) -> None:
        if node_id not in self.routers and node_id not in self.endpoints:
            raise ValueError(f"Unknown node '{node_id}'.")

    def _preferred_direction(
        self, src_router: Router, dst_router: Router
    ) -> Optional[str]:
        if not src_router.position or not dst_router.position:
            return None
        dx = float(dst_router.position["x"]) - float(src_router.position["x"])
        dy = float(dst_router.position["y"]) - float(src_router.position["y"])
        if abs(dx) < 1e-9 and abs(dy) < 1e-9:
            return None
        if abs(dx) >= abs(dy):
            return "East" if dx >= 0 else "West"
        return "South" if dy >= 0 else "North"

    def _should_preserve_geometry(
        self, link: Link, src_router: Router, dst_router: Router
    ) -> bool:
        if not src_router.position or not dst_router.position:
            return False
        dx = float(dst_router.position["x"]) - float(src_router.position["x"])
        dy = float(dst_router.position["y"]) - float(src_router.position["y"])
        if "mesh-horizontal" == (link.link_type or ""):
            return abs(dx) > 1e-9 and abs(dy) < 1e-9
        if "mesh-vertical" == (link.link_type or ""):
            return abs(dy) > 1e-9 and abs(dx) < 1e-9
        return abs(dx) < 1e-9 or abs(dy) < 1e-9

    def _assign_direction_for_link(
        self,
        link: Link,
        src_router: Router,
        dst_router: Router,
        router_loads: Dict[str, Dict[str, int]],
        policy: str,
    ) -> str:
        preferred = self._preferred_direction(src_router, dst_router)
        if policy == "auto" and preferred and self._should_preserve_geometry(
            link, src_router, dst_router
        ):
            return preferred
        return self._choose_direction(
            router_loads[link.src], preferred, router_loads[link.dst]
        )

    def _choose_direction(
        self,
        src_loads: Dict[str, int],
        preferred: Optional[str],
        dst_loads: Dict[str, int],
    ) -> str:
        choices = []
        for side in CARDINAL_DIRECTIONS:
            reverse = _opposite_direction(side)
            geometry_penalty = 0 if preferred is None or side == preferred else 1
            score = src_loads[side] + dst_loads[reverse] + geometry_penalty
            choices.append((score, src_loads[side], dst_loads[reverse], side))
        choices.sort(key=lambda item: (item[0], item[1], item[2], item[3]))
        return choices[0][3]
