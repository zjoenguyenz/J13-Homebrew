#!/usr/bin/env bash
# mcp.sh TOOL ['{"json":"args"}']  — call any PS5Upload MCP tool (http://127.0.0.1:19113/mcp).
#   ./mcp.sh tools                                  list the tool names
#   ./mcp.sh rp_session                             what Remote Play streams now
#   ./mcp.sh payloads_send '{"console":"192.168.68.66","path":"/home/me/x.elf"}'
#   ./mcp.sh keys up up cross                       press buttons in order (Remote Play)
here=$(cd "$(dirname "$0")" && pwd)
case "${1:-}" in
  tools|keys|frame|-h|--help|"") exec python3 "$here/ps5mcp.py" "$@" ;;
  *) exec python3 "$here/ps5mcp.py" call "$@" ;;
esac
