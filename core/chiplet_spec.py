import json
from pathlib import Path
from typing import Dict, Tuple

from .common import default_metadata
from .types import ImportedChipletConstraint, ImportedChipletSpec


def load_chiplet_spec(path: Path) -> ImportedChipletSpec:
    raw = path.read_text()
    data = json.loads(raw)

    chiplets: Dict[str, ImportedChipletConstraint] = {}
    for name, value in data.get("chiplets", {}).items():
        chiplets[name] = ImportedChipletConstraint(
            name=name,
            l1_count=int(value.get("l1", value.get("l1_count", 0))),
            l2_count=int(value.get("l2", value.get("l2_count", 0))),
            dir_count=int(value.get("dir", value.get("dir_count", 0))),
            metadata=default_metadata(value.get("metadata")),
        )

    allowed = []
    for pair in data.get("interconnections", data.get("allowed_interconnections", [])):
        if len(pair) != 2:
            raise ValueError("Each interconnection pair must have exactly two chiplet names.")
        left, right = str(pair[0]), str(pair[1])
        allowed.append(tuple(sorted((left, right))))

    return ImportedChipletSpec(
        chiplets=chiplets,
        allowed_interconnections=sorted(set(allowed)),
        metadata=default_metadata(data.get("metadata")),
    )
