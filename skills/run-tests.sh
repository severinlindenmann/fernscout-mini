#!/bin/sh
# Run every skill's tests (Python standard library only). Exit code is non-zero when any fails.
cd "$(dirname "$0")" || exit 1
rc=0
for d in */; do
  ls "$d"test_*.py >/dev/null 2>&1 || continue
  echo "== ${d%/}"
  python3 -m unittest discover -s "$d" -p 'test_*.py' || rc=1
done
exit $rc
