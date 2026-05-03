#!/usr/bin/env bash
# Source this file in a shell to make the local helper commands available for
# the current terminal session.

_network_api_activate_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

case ":${PATH}:" in
    *":${_network_api_activate_dir}/bin:"*) ;;
    *) export PATH="${_network_api_activate_dir}/bin:${PATH}" ;;
esac

unset _network_api_activate_dir
