#!/usr/bin/env bash
# frame.sh [OUT.jpg|OUT.png] [MAX_WIDTH]  — save the PS5's Remote Play picture now (rp_frame).
#   ./frame.sh                 -> frame.jpg, 1280 px wide
#   ./frame.sh shot.png 0      -> full size PNG
here=$(cd "$(dirname "$0")" && pwd)
exec python3 "$here/ps5mcp.py" frame "${1:-frame.jpg}" "${2:-1280}"
