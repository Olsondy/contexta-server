#!/usr/bin/env python3
"""Publish the fail-closed object-storage capacity state consumed by Web and Worker."""

from __future__ import annotations

import argparse
import datetime as dt
import glob
import json
import os
import re
import shutil
import sys
import tempfile
from pathlib import Path

LOG_LINE = re.compile(r'^\S+ \S+ \S+ \[([^]]+)] "\S+ \S+ \S+" \d+ (\d+) ')


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--state-root", default="/srv/contexta/state/storage")
    parser.add_argument("--filesystem", default="/srv/contexta")
    parser.add_argument("--media-root", default="/srv/contexta/infra/garage/data")
    parser.add_argument("--access-log", default="/var/log/nginx/contexta-objects-access.log*")
    parser.add_argument("--now", help="ISO-8601 UTC time used only by deterministic tests")
    parser.add_argument("--disk-used-percent", type=float, help="fault-injection override")
    parser.add_argument("--media-bytes", type=int, help="fault-injection override")
    parser.add_argument("--monthly-egress-bytes", type=int, help="fault-injection override")
    return parser.parse_args()


def directory_bytes(path: Path) -> int:
    if not path.exists():
        return 0
    return sum(item.stat().st_size for item in path.rglob("*") if item.is_file())


def load_json(path: Path, fallback: dict) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        return fallback


def measure_egress(pattern: str, ledger_path: Path, now: dt.datetime) -> tuple[int, bool]:
    month = now.strftime("%Y-%m")
    ledger = load_json(ledger_path, {"month": month, "bytes": 0, "files": {}})
    if ledger.get("month") != month:
        ledger = {"month": month, "bytes": 0, "files": {}}
    tracked = ledger.setdefault("files", {})
    incomplete = bool(ledger.get("incomplete", False))
    last_checked_raw = ledger.get("checkedAt")
    try:
        last_checked = dt.datetime.fromisoformat(str(last_checked_raw).replace("Z", "+00:00"))
    except ValueError:
        last_checked = None
    missed_rotation_window = last_checked is None or now - last_checked > dt.timedelta(hours=23)
    for raw_path in sorted(glob.glob(pattern)):
        path = Path(raw_path)
        if path.suffix == ".gz":
            # delaycompress leaves yesterday's file readable for one full probe interval.
            # A long probe gap means a compressed file may have escaped the byte ledger.
            if missed_rotation_window and dt.datetime.fromtimestamp(
                path.stat().st_mtime, tz=dt.timezone.utc
            ).strftime("%Y-%m") == month:
                incomplete = True
            continue
        try:
            stat = path.stat()
            identity = f"{stat.st_dev}:{stat.st_ino}"
            offset = int(tracked.get(identity, {}).get("offset", 0))
            if offset > stat.st_size:
                offset = 0
            with path.open("rb") as handle:
                handle.seek(offset)
                chunk = handle.read()
                end = handle.tell()
            for raw_line in chunk.splitlines():
                line = raw_line.decode("utf-8", errors="replace")
                match = LOG_LINE.match(line)
                if not match:
                    continue
                try:
                    occurred = dt.datetime.strptime(match.group(1), "%d/%b/%Y:%H:%M:%S %z")
                except ValueError:
                    continue
                if occurred.strftime("%Y-%m") == month:
                    ledger["bytes"] = int(ledger["bytes"]) + int(match.group(2))
            tracked[identity] = {"offset": end, "path": raw_path}
        except OSError:
            incomplete = True
    ledger["checkedAt"] = now.isoformat().replace("+00:00", "Z")
    ledger["incomplete"] = incomplete
    ledger_path.write_text(json.dumps(ledger, sort_keys=True) + "\n", encoding="utf-8")
    return int(ledger["bytes"]), incomplete


def atomic_json(path: Path, value: dict) -> None:
    path.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(value, handle, sort_keys=True)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(temporary, 0o644)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def main() -> int:
    args = parse_args()
    now = (
        dt.datetime.fromisoformat(args.now.replace("Z", "+00:00"))
        if args.now
        else dt.datetime.now(dt.timezone.utc)
    )
    state_root = Path(args.state_root)
    state_root.mkdir(mode=0o755, parents=True, exist_ok=True)
    total, used, _ = shutil.disk_usage(args.filesystem)
    disk_percent = (
        args.disk_used_percent
        if args.disk_used_percent is not None
        else round(used * 100 / total, 2)
    )
    media_bytes = (
        args.media_bytes
        if args.media_bytes is not None
        else directory_bytes(Path(args.media_root))
    )
    if args.monthly_egress_bytes is None:
        monthly_egress, traffic_incomplete = measure_egress(
            args.access_log, state_root / "traffic-ledger.json", now
        )
    else:
        monthly_egress, traffic_incomplete = args.monthly_egress_bytes, False
    gib = 1024**3
    alerts: list[str] = []
    if disk_percent >= 70:
        alerts.append("disk_warning")
    if disk_percent >= 80:
        alerts.append("disk_write_block")
    if media_bytes >= 15 * gib:
        alerts.append("media_migration_evaluation")
    if media_bytes >= 20 * gib:
        alerts.append("media_migration_required")
    if monthly_egress >= 300 * gib:
        alerts.append("egress_warning")
    if monthly_egress >= 400 * gib:
        alerts.append("egress_migration_preparation")
    if traffic_incomplete:
        alerts.append("egress_measurement_incomplete")
    writes_allowed = disk_percent < 80
    state = {
        "schemaVersion": "object-storage-capacity.v1",
        "checkedAt": now.isoformat().replace("+00:00", "Z"),
        "writesAllowed": writes_allowed,
        "retryWhen": (
            "系统盘使用率降至 80% 以下且下一次容量探针确认后重试"
            if not writes_allowed
            else "当前允许写入"
        ),
        "singleFailureDomain": True,
        "disk": {"usedPercent": disk_percent, "warningPercent": 70, "blockPercent": 80},
        "media": {
            "bytes": media_bytes,
            "evaluateAtBytes": 15 * gib,
            "hardPlanningAtBytes": 20 * gib,
        },
        "monthlyEgress": {
            "month": now.strftime("%Y-%m"),
            "bytes": monthly_egress,
            "warningAtBytes": 300 * gib,
            "migrationAtBytes": 400 * gib,
            "measurementIncomplete": traffic_incomplete,
        },
        "alerts": alerts,
    }
    atomic_json(state_root / "status.json", state)
    block_marker = state_root / "WRITE_BLOCKED"
    if writes_allowed:
        block_marker.unlink(missing_ok=True)
    else:
        block_marker.write_text(state["retryWhen"] + "\n", encoding="utf-8")
        os.chmod(block_marker, 0o644)
    print(json.dumps({"writesAllowed": writes_allowed, "alerts": alerts}, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
