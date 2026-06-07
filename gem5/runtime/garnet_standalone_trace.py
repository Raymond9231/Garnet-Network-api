import argparse
import importlib.util
import os
import sys
from pathlib import Path
from typing import Optional

import m5
from m5.defines import buildEnv
from m5.objects import *
from m5.util import addToPath

from network_api_baseline.config import GEM5_CONFIGS_DIR, RUNTIME_TOPOLOGY_ROOT, TRACE_SETTINGS
from network_api_baseline.core.flit_trace import build_visual_trace_bundle

CONFIGS_DIR = str(GEM5_CONFIGS_DIR)
if CONFIGS_DIR not in sys.path:
    sys.path.insert(0, CONFIGS_DIR)
addToPath(CONFIGS_DIR)

from common import Options
from ruby import Ruby

from network_api_baseline.gem5.runtime.common import finalize_imports, prepare_imports


def _prepare_exported_topology():
    export_path = os.environ.get("NETWORK_API_EXPORT_PATH")
    if not export_path:
        return
    prepare_imports()
    module_path = RUNTIME_TOPOLOGY_ROOT / "ExportedNetwork.py"
    spec = importlib.util.spec_from_file_location(
        "topologies.ExportedNetwork", module_path
    )
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Could not load ExportedNetwork topology from {module_path}.")
    module = importlib.util.module_from_spec(spec)
    sys.modules["topologies.ExportedNetwork"] = module
    spec.loader.exec_module(module)
    finalize_imports()


def _resolve_visualization_topology_path() -> Optional[Path]:
    export_path = os.environ.get("NETWORK_API_EXPORT_PATH")
    if not export_path:
        return None
    path = Path(export_path).resolve().with_name("visualization_topology.json")
    if path.exists():
        return path
    return None


def _write_visual_trace_bundle(args) -> None:
    raw_trace_path = Path(m5.options.outdir) / args.flit_trace_filename
    if not raw_trace_path.exists():
        return
    build_visual_trace_bundle(
        raw_trace_path=raw_trace_path,
        topology_path=_resolve_visualization_topology_path(),
        run_name=Path(m5.options.outdir).name,
        metadata={
            "synthetic": args.synthetic,
            "injection_rate": args.injectionrate,
            "precision": args.precision,
            "sim_cycles": args.sim_cycles,
            "num_cpus": args.num_cpus,
            "num_dirs": args.num_dirs,
            "num_destinations": args.num_destinations if args.num_destinations >= 0 else args.num_dirs,
            "num_packets_max": args.num_packets_max,
            "inj_vnet": args.inj_vnet,
        },
    )


def main():
    parser = argparse.ArgumentParser()
    Options.addNoISAOptions(parser)

    parser.add_argument(
        "--synthetic",
        default="uniform_random",
        choices=[
            "uniform_random",
            "tornado",
            "bit_complement",
            "bit_reverse",
            "bit_rotation",
            "neighbor",
            "shuffle",
            "transpose",
        ],
    )
    parser.add_argument("-i", "--injectionrate", type=float, default=0.1)
    parser.add_argument("--precision", type=int, default=3)
    parser.add_argument("--sim-cycles", type=int, default=1000)
    parser.add_argument(
        "--num-destinations",
        type=int,
        default=-1,
        help=(
            "Number of synthetic destination terminals used by the traffic "
            "generator. Defaults to num_dirs, matching gem5's "
            "garnet_synth_traffic.py and the GarnetSyntheticTraffic "
            "cache-to-directory traffic model."
        ),
    )
    parser.add_argument("--num-packets-max", type=int, default=-1)
    parser.add_argument("--single-sender-id", type=int, default=-1)
    parser.add_argument("--single-dest-id", type=int, default=-1)
    parser.add_argument(
        "--inj-vnet",
        type=int,
        default=-1,
        choices=[-1, 0, 1, 2],
    )
    parser.add_argument(
        "--flit-trace-enable",
        action="store_true",
        help="Enable structured Garnet flit trace logging.",
    )
    parser.add_argument(
        "--flit-trace-filename",
        default=TRACE_SETTINGS.flit_trace_filename,
        help="Trace filename written into gem5's output directory.",
    )
    parser.add_argument(
        "--skip-ruby-mem-setup",
        action="store_true",
        help=(
            "Skip Ruby memory-controller/interleaving setup for synthetic "
            "standalone runs. This allows arbitrary directory endpoint counts "
            "to be used as pure network sinks."
        ),
    )

    Ruby.define_options(parser)
    args = parser.parse_args()

    if buildEnv["PROTOCOL"] != "Garnet_standalone":
        raise RuntimeError("This script requires a Garnet_standalone build.")

    _prepare_exported_topology()

    if args.skip_ruby_mem_setup:
        def _setup_synthetic_directory_ranges(system, ruby, dir_cntrls, options):
            line_size = int(options.cacheline_size)
            synthetic_ranges = []
            synthetic_memories = []
            for index, dir_cntrl in enumerate(dir_cntrls):
                addr_range = AddrRange(index * line_size, size=line_size)
                dir_cntrl.addr_ranges = [addr_range]
                if hasattr(dir_cntrl, "directory"):
                    dir_cntrl.directory.addr_ranges = [addr_range]
                backing_mem = SimpleMemory(range=addr_range, latency="1ns")
                dir_cntrl.memory_out_port = backing_mem.port
                synthetic_memories.append(backing_mem)
                synthetic_ranges.append(addr_range)
            ruby.block_size_bytes = line_size
            ruby._synthetic_dir_ranges = synthetic_ranges
            system.synthetic_dir_memories = synthetic_memories

        Ruby.setup_memory_controllers = _setup_synthetic_directory_ranges

    num_destinations = args.num_destinations
    if num_destinations < 0:
        num_destinations = args.num_dirs

    cpus = [
        GarnetSyntheticTraffic(
            num_packets_max=args.num_packets_max,
            single_sender=args.single_sender_id,
            single_dest=args.single_dest_id,
            sim_cycles=args.sim_cycles,
            traffic_type=args.synthetic,
            inj_rate=args.injectionrate,
            inj_vnet=args.inj_vnet,
            precision=args.precision,
            num_dest=num_destinations,
        )
        for _ in range(args.num_cpus)
    ]

    system = System(cpu=cpus, mem_ranges=[AddrRange(args.mem_size)])
    system.voltage_domain = VoltageDomain(voltage=args.sys_voltage)
    system.clk_domain = SrcClockDomain(
        clock=args.sys_clock, voltage_domain=system.voltage_domain
    )

    Ruby.create_system(args, False, system)

    system.ruby.clk_domain = SrcClockDomain(
        clock=args.ruby_clock, voltage_domain=system.voltage_domain
    )
    if hasattr(system.ruby.network, "flit_trace_enable"):
        system.ruby.network.flit_trace_enable = args.flit_trace_enable
    if hasattr(system.ruby.network, "flit_trace_filename"):
        system.ruby.network.flit_trace_filename = args.flit_trace_filename

    for i, ruby_port in enumerate(system.ruby._cpu_ports):
        cpus[i].test = ruby_port.in_ports

    root = Root(full_system=False, system=system)
    root.system.mem_mode = "timing"

    m5.ticks.setGlobalFrequency("1ps")
    m5.instantiate()
    exit_event = m5.simulate(args.abs_max_tick)
    if args.flit_trace_enable:
        _write_visual_trace_bundle(args)
    print("Exiting @ tick", m5.curTick(), "because", exit_event.getCause())


if __name__ == "__m5_main__":
    main()
