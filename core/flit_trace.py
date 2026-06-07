from __future__ import annotations

from dataclasses import dataclass
import json
from pathlib import Path
import random
import re
from typing import Any, Dict, List, Optional, Tuple

from network_api_baseline.config import TRACE_SETTINGS

TRACE_TOKEN_RE = re.compile(r"(\w+)=([^\s]+)")
VISUAL_TRACE_SUFFIX = ".visual.json"
VISUAL_TRACE_FORMAT = "network_api_visual_trace/v1"
RAW_TRACE_REQUIRED_FIELDS = {
    "tick",
    "event",
    "packet",
    "flit",
    "vnet",
    "vc",
    "src_router",
    "dest_router",
}


@dataclass
class FlitTraceEvent:
    tick: int
    event: str
    packet: int
    flit: int
    trace_uid: str
    vnet: int
    vc: int
    src_router: str
    dest_router: str
    details: Dict[str, str]
    lifecycle_key: str = ""
    resolved_from: str = ""
    resolved_to: str = ""
    resolved_link: str = ""

    @property
    def flit_key(self) -> str:
        if self.lifecycle_key:
            return self.lifecycle_key
        if self.trace_uid:
            return self.trace_uid
        return f"packet{self.packet}/flit{self.flit}:{self.src_router}->{self.dest_router}"

    def to_dict(self) -> Dict[str, object]:
        payload = {
            "tick": self.tick,
            "event": self.event,
            "packet": self.packet,
            "flit": self.flit,
            "trace_uid": self.trace_uid,
            "flit_key": self.flit_key,
            "vnet": self.vnet,
            "vc": self.vc,
            "src_router": self.src_router,
            "dest_router": self.dest_router,
            "details": self.details,
        }
        if self.resolved_from:
            payload["resolved_from"] = self.resolved_from
        if self.resolved_to:
            payload["resolved_to"] = self.resolved_to
        if self.resolved_link:
            payload["resolved_link"] = self.resolved_link
        return payload


def visual_trace_bundle_path(trace_path: Path) -> Path:
    return trace_path.with_name(f"{trace_path.stem}{VISUAL_TRACE_SUFFIX}")


def parse_flit_trace(trace_path: Path) -> List[FlitTraceEvent]:
    payload = load_trace_payload(trace_path)
    if payload.get("format") == VISUAL_TRACE_FORMAT:
        events: List[FlitTraceEvent] = []
        for item in payload.get("events", []):
            events.append(_event_from_dict(item))
        return events
    return _parse_raw_trace(trace_path)


def load_trace_payload(trace_path: Path) -> Dict[str, Any]:
    path = Path(trace_path)
    if path.suffix == ".json" or path.name.endswith(VISUAL_TRACE_SUFFIX):
        data = json.loads(path.read_text())
        if data.get("format") != VISUAL_TRACE_FORMAT:
            raise ValueError(f"Unsupported visual trace format in {path}")
        return data

    bundle_path = visual_trace_bundle_path(path)
    if bundle_path.exists():
        data = json.loads(bundle_path.read_text())
        if data.get("format") == VISUAL_TRACE_FORMAT:
            return data

    events = _parse_raw_trace(path)
    return {
        "format": "network_api_raw_trace/v0",
        "source": str(path),
        "summary": summarize_flit_trace(events),
        "events": [event.to_dict() for event in events],
        "topology": None,
        "metadata": {},
    }


def build_visual_trace_bundle(
    raw_trace_path: Path,
    topology_path: Optional[Path] = None,
    output_path: Optional[Path] = None,
    run_name: str = "",
    metadata: Optional[Dict[str, Any]] = None,
) -> Path:
    raw_trace_path = Path(raw_trace_path)
    events = _parse_raw_trace(raw_trace_path)
    topology = None
    if topology_path is not None and Path(topology_path).exists():
        topology = json.loads(Path(topology_path).read_text())

    event_dicts = [event.to_dict() for event in events]
    _annotate_events_for_visuals(event_dicts, topology)

    payload = {
        "format": VISUAL_TRACE_FORMAT,
        "run_name": run_name,
        "source_trace_path": str(raw_trace_path),
        "summary": summarize_flit_trace(events),
        "topology": topology,
        "metadata": metadata or {},
        "events": event_dicts,
    }

    destination = Path(output_path) if output_path is not None else visual_trace_bundle_path(raw_trace_path)
    destination.write_text(json.dumps(payload, indent=2))
    return destination


def summarize_flit_trace(events: List[FlitTraceEvent]) -> Dict[str, object]:
    interval = busiest_interval(events, TRACE_SETTINGS.busiest_interval_ticks)
    sampled_flits = sample_flits_in_interval(
        events,
        interval,
        limit=TRACE_SETTINGS.focused_flit_limit,
    )
    routers = sorted(
        {
            router
            for event in events
            for router in (
                event.src_router,
                event.dest_router,
                event.details.get("router"),
            )
            if router
        },
        key=_router_sort_key,
    )
    flits = sorted({event.flit_key for event in events}, key=_flit_sort_key)
    return {
        "event_count": len(events),
        "flits": flits,
        "routers": routers,
        "tick_min": min((event.tick for event in events), default=0),
        "tick_max": max((event.tick for event in events), default=0),
        "busiest_interval": {
            "start": interval[0],
            "end": interval[1],
        },
        "sampled_flits": sampled_flits,
    }


def busiest_interval(
    events: List[FlitTraceEvent],
    window_size: int = TRACE_SETTINGS.busiest_interval_ticks,
) -> Tuple[int, int]:
    if not events:
        return (0, window_size)
    min_tick = min(event.tick for event in events)
    max_tick = max(event.tick for event in events)
    best = (min_tick, min_tick + window_size)
    best_count = -1
    start = (min_tick // window_size) * window_size
    while start <= max_tick:
        end = start + window_size
        count = sum(
            1
            for event in events
            if start <= event.tick < end and event.event in _movement_events()
        )
        if count > best_count:
            best_count = count
            best = (start, end)
        start += window_size
    return best


def sample_flits_in_interval(
    events: List[FlitTraceEvent],
    interval: Tuple[int, int],
    limit: int = TRACE_SETTINGS.focused_flit_limit,
) -> List[str]:
    start, end = interval
    event_map: Dict[str, set] = {}
    inject_in_interval = set()
    for event in events:
        bucket = event_map.setdefault(event.flit_key, set())
        bucket.add(event.event)
        if event.event == "inject" and start <= event.tick < end:
            inject_in_interval.add(event.flit_key)

    complete_flits = sorted(
        [
            flit_key
            for flit_key in inject_in_interval
            if "inject" in event_map.get(flit_key, set())
            and "eject" in event_map.get(flit_key, set())
        ],
        key=_flit_sort_key,
    )
    flits = complete_flits
    if not flits:
        flits = sorted(inject_in_interval, key=_flit_sort_key)
    if len(flits) <= limit:
        return flits
    sample = random.sample(flits, limit)
    return sorted(sample, key=_flit_sort_key)


def _parse_raw_trace(trace_path: Path) -> List[FlitTraceEvent]:
    events: List[FlitTraceEvent] = []
    uid_generation: Dict[str, int] = {}
    uid_active: Dict[str, int] = {}
    for raw_line in trace_path.read_text().splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        parts = dict(TRACE_TOKEN_RE.findall(line))
        if not parts:
            continue
        if not RAW_TRACE_REQUIRED_FIELDS.issubset(parts):
            continue

        raw_uid = parts.get("trace_uid", "")
        lifecycle_key = ""
        event_name = parts.get("event", "")
        if raw_uid:
            if event_name == "inject":
                uid_generation[raw_uid] = uid_generation.get(raw_uid, 0) + 1
                uid_active[raw_uid] = uid_generation[raw_uid]
            generation = uid_active.get(raw_uid, uid_generation.get(raw_uid, 0))
            if generation:
                lifecycle_key = f"{raw_uid}#{generation}"

        event = FlitTraceEvent(
            tick=int(parts["tick"]),
            event=event_name,
            packet=int(parts["packet"]),
            flit=int(parts["flit"]),
            trace_uid=raw_uid,
            vnet=int(parts["vnet"]),
            vc=int(parts["vc"]),
            src_router=parts["src_router"],
            dest_router=parts["dest_router"],
            details={
                key: value
                for key, value in parts.items()
                if key
                not in {
                    "tick",
                    "event",
                    "packet",
                    "flit",
                    "trace_uid",
                    "vnet",
                    "vc",
                    "src_router",
                    "dest_router",
                }
            },
            lifecycle_key=lifecycle_key,
        )
        events.append(event)
        if raw_uid and event_name == "eject":
            uid_active.pop(raw_uid, None)
    return events


def _event_from_dict(item: Dict[str, Any]) -> FlitTraceEvent:
    details = dict(item.get("details", {}))
    return FlitTraceEvent(
        tick=int(item["tick"]),
        event=str(item["event"]),
        packet=int(item["packet"]),
        flit=int(item["flit"]),
        trace_uid=str(item.get("trace_uid", "")),
        vnet=int(item["vnet"]),
        vc=int(item["vc"]),
        src_router=str(item["src_router"]),
        dest_router=str(item["dest_router"]),
        details={str(key): str(value) for key, value in details.items()},
        lifecycle_key=str(item.get("flit_key", "")),
        resolved_from=str(item.get("resolved_from", "")),
        resolved_to=str(item.get("resolved_to", "")),
        resolved_link=str(item.get("resolved_link", "")),
    )


def _annotate_events_for_visuals(
    events: List[Dict[str, Any]],
    topology: Optional[Dict[str, Any]],
) -> None:
    router_meta = _router_metadata(topology)

    for event in events:
        details = dict(event.get("details", {}))
        src_meta = router_meta.get(str(event.get("src_router", "")), {})
        dest_meta = router_meta.get(str(event.get("dest_router", "")), {})
        router_id = str(details.get("router", ""))
        hop_router_meta = router_meta.get(router_id, {})

        if src_meta:
            details.setdefault("src_chiplet", str(src_meta.get("chiplet", "")))
            details.setdefault("src_network_role", str(src_meta.get("network_role", "")))
            details.setdefault("src_x", str(src_meta.get("x", "")))
            details.setdefault("src_y", str(src_meta.get("y", "")))
        if dest_meta:
            details.setdefault("dest_chiplet", str(dest_meta.get("chiplet", "")))
            details.setdefault("dest_network_role", str(dest_meta.get("network_role", "")))
            details.setdefault("dest_x", str(dest_meta.get("x", "")))
            details.setdefault("dest_y", str(dest_meta.get("y", "")))
        if router_id and hop_router_meta:
            details.setdefault("router_chiplet", str(hop_router_meta.get("chiplet", "")))
            details.setdefault("router_network_role", str(hop_router_meta.get("network_role", "")))
            details.setdefault("router_x", str(hop_router_meta.get("x", "")))
            details.setdefault("router_y", str(hop_router_meta.get("y", "")))

        event["details"] = details

    _annotate_resolved_links(events)


def _router_metadata(topology: Optional[Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
    if not topology:
        return {}
    router_to_chiplet = {
        str(key): str(value) for key, value in (topology.get("routerToChiplet") or {}).items()
    }
    metadata: Dict[str, Dict[str, Any]] = {}
    for router in topology.get("routers", []):
        router_id = str(router.get("id", ""))
        if not router_id:
            continue
        metadata[router_id] = {
            "chiplet": router_to_chiplet.get(router_id, ""),
            "network_role": router.get("network_role", ""),
            "x": router.get("x", ""),
            "y": router.get("y", ""),
        }
    return metadata


def _annotate_resolved_links(events: List[Dict[str, Any]]) -> None:
    by_flit: Dict[str, List[int]] = {}
    for index, event in enumerate(events):
        event.setdefault("resolved_from", "")
        event.setdefault("resolved_to", "")
        event.setdefault("resolved_link", "")
        by_flit.setdefault(str(event.get("flit_key", "")), []).append(index)

    for indices in by_flit.values():
        for offset, index in enumerate(indices):
            event = events[index]
            if event.get("event") != "router_recv":
                continue
            details = event.get("details", {})
            router = str(details.get("router", ""))
            inport = str(details.get("inport", ""))
            if inport == "Local":
                for prev_offset in range(offset - 1, -1, -1):
                    prev_event = events[indices[prev_offset]]
                    if prev_event.get("event") == "inject":
                        event["resolved_from"] = f"I:{prev_event.get('details', {}).get('interface', 'interface')}"
                        event["resolved_to"] = router
                        break
                    if prev_event.get("event") in {"router_send", "eject"}:
                        break

        for offset, index in enumerate(indices):
            event = events[index]
            if event.get("event") != "router_send":
                continue
            details = event.get("details", {})
            from_router = str(details.get("router", ""))
            outport = str(details.get("outport", ""))

            if outport == "Local":
                for next_offset in range(offset + 1, len(indices)):
                    next_event = events[indices[next_offset]]
                    if next_event.get("event") == "eject":
                        event["resolved_from"] = from_router
                        event["resolved_to"] = f"I:{next_event.get('details', {}).get('interface', 'interface')}"
                        break
                    if next_event.get("event") in {"router_recv", "inject"}:
                        break
                continue

            for next_offset in range(offset + 1, len(indices)):
                next_event = events[indices[next_offset]]
                if next_event.get("event") == "router_recv":
                    to_router = str(next_event.get("details", {}).get("router", ""))
                    if from_router and to_router and from_router != to_router:
                        key = link_key(from_router, to_router)
                        event["resolved_from"] = from_router
                        event["resolved_to"] = to_router
                        event["resolved_link"] = key
                        if not next_event.get("resolved_link"):
                            next_event["resolved_from"] = from_router
                            next_event["resolved_to"] = to_router
                            next_event["resolved_link"] = key
                    break
                if next_event.get("event") in {"eject", "inject"}:
                    break

        for offset, index in enumerate(indices):
            event = events[index]
            if event.get("event") != "router_wait":
                continue
            router = str(event.get("details", {}).get("router", ""))
            for next_offset in range(offset + 1, len(indices)):
                next_event = events[indices[next_offset]]
                if (
                    next_event.get("event") == "router_send"
                    and str(next_event.get("details", {}).get("router", "")) == router
                    and next_event.get("resolved_to")
                ):
                    event["resolved_from"] = router
                    event["resolved_to"] = str(next_event.get("resolved_to", ""))
                    event["resolved_link"] = str(next_event.get("resolved_link", ""))
                    break
                if next_event.get("event") in {"router_recv", "eject"}:
                    break


def link_key(left: str, right: str) -> str:
    return " <-> ".join(sorted([left, right], key=_router_sort_key))


def _movement_events():
    return {"inject", "router_send", "router_recv", "eject"}


def _router_sort_key(router_id: str):
    if router_id.startswith("R") and router_id[1:].isdigit():
        return int(router_id[1:])
    return router_id


def _flit_sort_key(flit_key: str):
    if flit_key.isdigit():
        return (0, int(flit_key))
    lifecycle_prefix, _, lifecycle_suffix = flit_key.partition("#")
    if lifecycle_suffix.isdigit():
        return (*_flit_sort_key(lifecycle_prefix), int(lifecycle_suffix))
    prefix, _, suffix = flit_key.partition("/")
    try:
        packet = int(prefix.replace("packet", ""))
    except ValueError:
        return (10**9, flit_key)

    flit_part = suffix.split(":", 1)[0]
    try:
        flit = int(flit_part.replace("flit", ""))
    except ValueError:
        return (packet, 10**9, flit_key)
    return (packet, flit, flit_key)
