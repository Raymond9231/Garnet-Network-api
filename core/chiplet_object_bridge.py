from dataclasses import dataclass
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple

from .common import default_metadata
from .types import ImportedChipletConstraint, ImportedChipletSpec


ENABLE_CHIPLET_OBJECT_BRIDGE = False


@dataclass
class TranslatedChipletObject:
    name: str
    imported_spec: ImportedChipletSpec
    routers_per_chiplet: Dict[str, int]
    memory_controllers_per_chiplet: Dict[str, int]
    raw_summary: Dict[str, Any]


def translate_chiplet_object(
    chiplet_object: Any, *, enabled: Optional[bool] = None
) -> TranslatedChipletObject:
    if enabled is None:
        enabled = ENABLE_CHIPLET_OBJECT_BRIDGE
    if not enabled:
        raise RuntimeError(
            "Chiplet object bridge is currently disabled. "
            "Set ENABLE_CHIPLET_OBJECT_BRIDGE = True when the chiplet-side "
            "object contract is finalized."
        )

    root = _normalize_mapping(chiplet_object)
    chiplet_entries = root.get("chiplets")
    if not isinstance(chiplet_entries, Sequence) or isinstance(
        chiplet_entries, (str, bytes)
    ):
        raise ValueError(
            "Chiplet object must provide a 'chiplets' sequence with per-chiplet data."
        )

    system_name = str(root.get("name", "chiplet_object"))
    imported_constraints: Dict[str, ImportedChipletConstraint] = {}
    routers_per_chiplet: Dict[str, int] = {}
    memory_per_chiplet: Dict[str, int] = {}

    for entry in chiplet_entries:
        chiplet = _normalize_mapping(entry)
        chiplet_name = str(
            chiplet.get("name", chiplet.get("id", chiplet.get("chiplet_name", "")))
        )
        if not chiplet_name:
            raise ValueError("Each chiplet entry must define a name or id.")

        router_count = _read_int(
            chiplet,
            "router_count",
            "num_routers",
            "routers",
        )
        if router_count <= 0:
            raise ValueError(
                f"Chiplet '{chiplet_name}' must define a positive router count."
            )

        cpu_count = _read_int(chiplet, "cpu_count", "num_cpus", default=0)
        l1_count = _read_int(chiplet, "l1_count", "l1", default=cpu_count)
        l2_count = _read_int(chiplet, "l2_count", "l2", default=0)
        dir_count = _read_int(chiplet, "dir_count", "dir", default=0)
        memory_controller_count = _read_int(
            chiplet,
            "memory_controller_count",
            "memory_controller",
            "mem_ctrl_count",
            default=0,
        )

        routers_per_chiplet[chiplet_name] = router_count
        memory_per_chiplet[chiplet_name] = memory_controller_count
        imported_constraints[chiplet_name] = ImportedChipletConstraint(
            name=chiplet_name,
            l1_count=l1_count,
            l2_count=l2_count,
            dir_count=dir_count,
            metadata=default_metadata(
                {
                    "router_count": router_count,
                    "cpu_count": cpu_count,
                    "memory_controller_count": memory_controller_count,
                }
            ),
        )

    allowed_interconnections = _normalize_interconnections(
        root.get("interconnections", root.get("connections", []))
    )
    imported_spec = ImportedChipletSpec(
        chiplets=imported_constraints,
        allowed_interconnections=allowed_interconnections,
        metadata=default_metadata(
            {
                "source": "chiplet_object_bridge",
                "system_name": system_name,
                "declared_num_chiplets": _read_int(
                    root, "num_chiplets", default=len(imported_constraints)
                ),
            }
        ),
    )

    return TranslatedChipletObject(
        name=system_name,
        imported_spec=imported_spec,
        routers_per_chiplet=routers_per_chiplet,
        memory_controllers_per_chiplet=memory_per_chiplet,
        raw_summary={
            "name": system_name,
            "chiplet_names": sorted(imported_constraints.keys()),
            "allowed_interconnections": [list(pair) for pair in allowed_interconnections],
        },
    )


def _normalize_mapping(value: Any) -> Dict[str, Any]:
    if isinstance(value, Mapping):
        return dict(value)
    if hasattr(value, "__dict__"):
        return {
            key: val
            for key, val in vars(value).items()
            if not key.startswith("_")
        }
    raise ValueError(
        "Chiplet object must be a mapping or an object with public attributes."
    )


def _read_int(mapping: Dict[str, Any], *keys: str, default: int = 0) -> int:
    for key in keys:
        if key not in mapping:
            continue
        value = mapping[key]
        if isinstance(value, (list, tuple)):
            return len(value)
        return int(value)
    return int(default)


def _normalize_interconnections(raw_pairs: Any) -> List[Tuple[str, str]]:
    if raw_pairs is None:
        return []
    if not isinstance(raw_pairs, Iterable) or isinstance(raw_pairs, (str, bytes)):
        raise ValueError("interconnections must be a sequence of pairs.")

    pairs = set()
    for item in raw_pairs:
        if isinstance(item, Mapping):
            left = str(item.get("left", item.get("src", "")))
            right = str(item.get("right", item.get("dst", "")))
        else:
            seq = list(item)
            if len(seq) != 2:
                raise ValueError(
                    "Each interconnection entry must contain exactly two chiplet names."
                )
            left, right = str(seq[0]), str(seq[1])
        if not left or not right:
            raise ValueError(
                "Interconnection entries must define both chiplet names."
            )
        pairs.add(tuple(sorted((left, right))))
    return sorted(pairs)
