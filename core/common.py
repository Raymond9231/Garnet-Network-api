from typing import Any, Dict, Optional


def default_metadata(metadata: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    merged = {"name-tags": "", "Transparency": True}
    if metadata:
        merged.update(metadata)
    return merged

