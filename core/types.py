from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple


@dataclass
class RouterSpec:
    id: str
    latency: int
    metadata: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "latency": self.latency,
            "metadata": self.metadata,
        }


@dataclass
class EndpointSpec:
    id: str
    endpoint_type: str
    attach_to: str
    metadata: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "endpoint_type": self.endpoint_type,
            "attach_to": self.attach_to,
            "metadata": self.metadata,
        }


@dataclass
class LinkSpec:
    src: str
    dst: str
    latency: int
    bandwidth: int
    bidirectional: bool = True
    weight: int = 1
    link_type: str = "fabric"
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


@dataclass
class TopologyTemplate:
    name: str
    routers: List[str]
    links: List[LinkSpec]
    metadata: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "name": self.name,
            "routers": list(self.routers),
            "links": [link.to_dict() for link in self.links],
            "metadata": self.metadata,
        }


@dataclass
class Chiplet:
    name: str
    topology_name: str
    routers: Dict[str, RouterSpec]
    internal_links: List[LinkSpec]
    role: str = "chiplet"
    endpoints: Dict[str, EndpointSpec] = field(default_factory=dict)
    metadata: Dict[str, Any] = field(default_factory=dict)
    endpoints_dirty: bool = True
    last_invalidation_reason: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "name": self.name,
            "topology_name": self.topology_name,
            "role": self.role,
            "routers": {
                router_id: router.to_dict()
                for router_id, router in self.routers.items()
            },
            "internal_links": [link.to_dict() for link in self.internal_links],
            "endpoints": {
                endpoint_id: endpoint.to_dict()
                for endpoint_id, endpoint in self.endpoints.items()
            },
            "metadata": self.metadata,
            "endpoints_dirty": self.endpoints_dirty,
            "last_invalidation_reason": self.last_invalidation_reason,
        }


@dataclass
class ImportedChipletConstraint:
    name: str
    l1_count: int = 0
    l2_count: int = 0
    dir_count: int = 0
    metadata: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "name": self.name,
            "l1_count": self.l1_count,
            "l2_count": self.l2_count,
            "dir_count": self.dir_count,
            "metadata": self.metadata,
        }


@dataclass
class ImportedChipletSpec:
    chiplets: Dict[str, ImportedChipletConstraint] = field(default_factory=dict)
    allowed_interconnections: List[Tuple[str, str]] = field(default_factory=list)
    metadata: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "chiplets": {
                name: constraint.to_dict()
                for name, constraint in self.chiplets.items()
            },
            "allowed_interconnections": [list(pair) for pair in self.allowed_interconnections],
            "metadata": self.metadata,
        }
