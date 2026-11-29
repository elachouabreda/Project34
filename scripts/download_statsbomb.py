#!/usr/bin/env python3
"""
Download StatsBomb Open Data for FIFA World Cup 2022.
Competition ID: 43 (FIFA World Cup), Season ID: 106 (2022).
Source: https://github.com/statsbomb/open-data
"""
import concurrent.futures
import json
import time
import urllib.request
from pathlib import Path

RAW_DIR = Path(__file__).resolve().parent.parent / "data" / "raw"
EVENTS_DIR = RAW_DIR / "events"
LINEUPS_DIR = RAW_DIR / "lineups"

BASE_URL = "https://raw.githubusercontent.com/statsbomb/open-data/master/data"
COMP_ID = 43
SEASON_ID = 106
CONCURRENCY = 8


def fetch_json(url: str, dest_path: Path) -> tuple[bool, int]:
    if dest_path.exists() and dest_path.stat().st_size > 0:
        return True, dest_path.stat().st_size
    with urllib.request.urlopen(url, timeout=30) as resp:
        data = resp.read()
    dest_path.write_bytes(data)
    return False, len(data)


def download_match(match: dict) -> tuple[bool, int]:
    mid = match["match_id"]
    c1, b1 = fetch_json(f"{BASE_URL}/events/{mid}.json", EVENTS_DIR / f"{mid}.json")
    c2, b2 = fetch_json(f"{BASE_URL}/lineups/{mid}.json", LINEUPS_DIR / f"{mid}.json")
    return (c1 and c2), (b1 + b2)


def main():
    t0 = time.perf_counter()
    EVENTS_DIR.mkdir(parents=True, exist_ok=True)
    LINEUPS_DIR.mkdir(parents=True, exist_ok=True)

    print("1. Downloading competitions.json and FIFA World Cup 2022 matches (43/106)...")
    fetch_json(f"{BASE_URL}/competitions.json", RAW_DIR / "competitions.json")
    matches_path = RAW_DIR / f"matches_{COMP_ID}_{SEASON_ID}.json"
    fetch_json(f"{BASE_URL}/matches/{COMP_ID}/{SEASON_ID}.json", matches_path)

    matches = json.loads(matches_path.read_text(encoding="utf-8"))
    print(f"   Found {len(matches)} matches in FIFA World Cup 2022.")

    total_bytes = 0
    downloaded = 0
    cached = 0

    print(f"2. Downloading events and lineups for {len(matches)} matches (workers={CONCURRENCY})...")
    with concurrent.futures.ThreadPoolExecutor(max_workers=CONCURRENCY) as pool:
        for was_cached, nbytes in pool.map(download_match, matches):
            total_bytes += nbytes
            if was_cached:
                cached += 1
            else:
                downloaded += 1

    sec = time.perf_counter() - t0
    print(
        f"Done in {sec:.2f}s. Matches downloaded: {downloaded}, cached: {cached}, "
        f"total raw size: {total_bytes / (1024 * 1024):.2f} MB."
    )


if __name__ == "__main__":
    main()
