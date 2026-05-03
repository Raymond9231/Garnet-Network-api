from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import random
from typing import Dict, List, Tuple

from network_api_baseline.config import TRACE_SETTINGS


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

    @property
    def flit_key(self) -> str:
        if self.lifecycle_key:
            return self.lifecycle_key
        if self.trace_uid:
            return self.trace_uid
        return f"packet{self.packet}/flit{self.flit}:{self.src_router}->{self.dest_router}"

    def to_dict(self) -> Dict[str, object]:
        return {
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


def parse_flit_trace(trace_path: Path) -> List[FlitTraceEvent]:
    events: List[FlitTraceEvent] = []
    uid_generation: Dict[str, int] = {}
    uid_active: Dict[str, int] = {}
    for raw_line in trace_path.read_text().splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        tokens = line.split()
        parts: Dict[str, str] = {}
        for token in tokens:
            if "=" not in token:
                continue
            key, value = token.split("=", 1)
            parts[key] = value

        raw_uid = parts.get("trace_uid", "")
        lifecycle_key = ""
        if raw_uid:
            if parts["event"] == "inject":
                uid_generation[raw_uid] = uid_generation.get(raw_uid, 0) + 1
                uid_active[raw_uid] = uid_generation[raw_uid]
            generation = uid_active.get(raw_uid, uid_generation.get(raw_uid, 0))
            if generation:
                lifecycle_key = f"{raw_uid}#{generation}"

        event = FlitTraceEvent(
            tick=int(parts["tick"]),
            event=parts["event"],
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
                    "vnet",
                    "vc",
                    "src_router",
                    "dest_router",
                }
            },
            lifecycle_key=lifecycle_key,
        )
        events.append(event)
        if raw_uid and parts["event"] == "eject":
            uid_active.pop(raw_uid, None)
    return events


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
