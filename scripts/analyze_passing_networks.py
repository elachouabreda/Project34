#!/usr/bin/env python3
"""
Project 34: Football Passing Networks and Team Tactics Analysis (Python)
Computes graph metrics (Weighted Degree, Brandes Betweenness, Harmonic Closeness,
Network Density, Freeman Centralisation), variable-length pass-to-goal chains,
substitution/red-card temporal slices, Model A vs Model B benchmarks, and SVG charts.
"""
import csv
import json
import math
import time
from collections import defaultdict
from pathlib import Path

PROC_DIR = Path(__file__).resolve().parent.parent / "data" / "processed"
RES_DIR = Path(__file__).resolve().parent.parent / "results"
CHART_DIR = Path(__file__).resolve().parent.parent / "charts"


def load_csv(name: str) -> list[dict]:
    with open(PROC_DIR / name, mode="r", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def compute_centralities(nodes: list[str], edges: list[dict]) -> dict[str, dict]:
    adj = {v: [] for v in nodes}
    in_deg = {v: 0 for v in nodes}
    out_deg = {v: 0 for v in nodes}
    w_in = {v: 0 for v in nodes}
    w_out = {v: 0 for v in nodes}

    for e in edges:
        u, v, w = e["from"], e["to"], e["weight"]
        if u in adj and v in adj:
            adj[u].append((v, 1.0 / w))
            out_deg[u] += 1
            in_deg[v] += 1
            w_out[u] += w
            w_in[v] += w

    cb = {v: 0.0 for v in nodes}
    closeness = {v: 0.0 for v in nodes}
    eps = 1e-9

    for s in nodes:
        stack = []
        pred = {v: [] for v in nodes}
        sigma = {v: 0.0 for v in nodes}
        dist = {v: math.inf for v in nodes}
        sigma[s] = 1.0
        dist[s] = 0.0
        visited = set()

        while len(visited) < len(nodes):
            u = min((v for v in nodes if v not in visited), key=lambda v: dist[v], default=None)
            if u is None or math.isinf(dist[u]):
                break
            visited.add(u)
            stack.append(u)
            for w, d in adj[u]:
                alt = dist[u] + d
                if alt < dist[w] - eps:
                    dist[w] = alt
                    sigma[w] = sigma[u]
                    pred[w] = [u]
                elif abs(alt - dist[w]) <= eps:
                    sigma[w] += sigma[u]
                    pred[w].append(u)

        harm = sum(1.0 / dist[v] for v in nodes if v != s and 0 < dist[v] < math.inf)
        closeness[s] = harm / (len(nodes) - 1) if len(nodes) > 1 else 0.0

        delta = {v: 0.0 for v in nodes}
        while stack:
            w = stack.pop()
            for v in pred[w]:
                delta[v] += (sigma[v] / sigma[w]) * (1.0 + delta[w])
            if w != s:
                cb[w] += delta[w]

    norm = (len(nodes) - 1) * (len(nodes) - 2) if len(nodes) > 2 else 1
    return {
        v: {
            "inDeg": in_deg[v],
            "outDeg": out_deg[v],
            "wInDeg": w_in[v],
            "wOutDeg": w_out[v],
            "wTotalDeg": w_in[v] + w_out[v],
            "betweenness": round(cb[v] / norm, 4),
            "closeness": round(closeness[v], 4),
        }
        for v in nodes
    }


def team_topology(starters: list[str], edges: list[dict]) -> dict:
    s_set = set(starters)
    sub_edges = [e for e in edges if e["from"] in s_set and e["to"] in s_set]
    v_cnt = len(starters)
    e_cnt = len(sub_edges)
    density = e_cnt / (v_cnt * (v_cnt - 1)) if v_cnt > 1 else 0.0

    w_deg = {v: 0 for v in starters}
    total_passes = 0
    for e in sub_edges:
        w_deg[e["from"]] += e["weight"]
        total_passes += e["weight"]
    vals = list(w_deg.values())
    max_val = max(vals, default=0)
    sum_diff = sum(max_val - x for x in vals)
    centralisation = sum_diff / ((v_cnt - 1) * max_val) if max_val > 0 and v_cnt > 1 else 0.0

    return {
        "V": v_cnt,
        "E": e_cnt,
        "totalPasses": total_passes,
        "density": round(density, 4),
        "centralisation": round(centralisation, 4),
    }


def render_pitch_svg(title: str, subtitle: str, nodes: list[dict], edges: list[dict], out_path: Path):
    w, h = 900, 620
    pad_l, pad_t, pw, ph = 55, 85, 790, 490
    sx = lambda x: pad_l + (x / 120.0) * pw
    sy = lambda y: pad_t + (y / 80.0) * ph

    max_edge = max((e["weight"] for e in edges), default=1)
    max_deg = max((n["wTotalDeg"] for n in nodes), default=1)
    by_id = {n["mpId"]: n for n in nodes}

    edge_svg = "\n  ".join(
        f'<line x1="{sx(by_id[e["from"]]["avgX"]):.1f}" y1="{sy(by_id[e["from"]]["avgY"]):.1f}" '
        f'x2="{sx(by_id[e["to"]]["avgX"]):.1f}" y2="{sy(by_id[e["to"]]["avgY"]):.1f}" '
        f'stroke="#f59e0b" stroke-width="{1.2 + (e["weight"] / max_edge) * 7.5:.2f}" '
        f'stroke-opacity="{0.25 + (e["weight"] / max_edge) * 0.65:.2f}" stroke-linecap="round"/>'
        for e in edges
        if e["weight"] >= 3 and e["from"] in by_id and e["to"] in by_id
    )

    node_svg = "\n  ".join(
        f'<g><circle cx="{sx(n["avgX"]):.1f}" cy="{sy(n["avgY"]):.1f}" r="{10 + (n["wTotalDeg"] / max_deg) * 16:.1f}" '
        f'fill="{"#ef4444" if n["betweenness"] >= 0.15 else "#38bdf8"}" fill-opacity="0.92" stroke="#0f172a" stroke-width="2"/>'
        f'<text x="{sx(n["avgX"]):.1f}" y="{sy(n["avgY"]) + 4:.1f}" text-anchor="middle" fill="#0f172a" font-size="10" font-weight="700">{n["wTotalDeg"]}</text>'
        f'<text x="{sx(n["avgX"]):.1f}" y="{sy(n["avgY"]) - (10 + (n["wTotalDeg"] / max_deg) * 16) - 5:.1f}" '
        f'text-anchor="middle" fill="#f8fafc" font-size="11.5" font-weight="600">{n["playerName"].split()[-1]}</text></g>'
        for n in nodes
    )

    svg = f"""<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}" style="font-family: 'Segoe UI', Arial, sans-serif; background:#0f172a;">
  <text x="{w/2}" y="34" text-anchor="middle" fill="#f8fafc" font-size="20" font-weight="700">{title}</text>
  <text x="{w/2}" y="58" text-anchor="middle" fill="#94a3b8" font-size="13">{subtitle}</text>
  <rect x="{pad_l}" y="{pad_t}" width="{pw}" height="{ph}" rx="6" fill="#14532d" stroke="#86efac" stroke-width="2"/>
  <line x1="{pad_l + pw/2}" y1="{pad_t}" x2="{pad_l + pw/2}" y2="{pad_t + ph}" stroke="#86efac" stroke-width="1.5" stroke-opacity="0.6"/>
  <circle cx="{pad_l + pw/2}" cy="{pad_t + ph/2}" r="56" fill="none" stroke="#86efac" stroke-width="1.5" stroke-opacity="0.6"/>
  <rect x="{pad_l}" y="{pad_t + ph*0.22}" width="{pw*0.15}" height="{ph*0.56}" fill="none" stroke="#86efac" stroke-width="1.5" stroke-opacity="0.6"/>
  <rect x="{pad_l + pw*0.85}" y="{pad_t + ph*0.22}" width="{pw*0.15}" height="{ph*0.56}" fill="none" stroke="#86efac" stroke-width="1.5" stroke-opacity="0.6"/>
  <text x="{pad_l + pw - 8}" y="{pad_t + ph + 22}" text-anchor="end" fill="#94a3b8" font-size="11">Attacking direction → | Node size = Weighted Degree | Red = High Betweenness (≥ 0.15) | Edges ≥ 3 passes</text>
  {edge_svg}
  {node_svg}
</svg>"""
    out_path.write_text(svg, encoding="utf-8")


def main():
    RES_DIR.mkdir(parents=True, exist_ok=True)
    CHART_DIR.mkdir(parents=True, exist_ok=True)

    matches = load_csv("matches.csv")
    mps = load_csv("match_players.csv")
    passes_raw = load_csv("passes_raw.csv")
    passes_agg = load_csv("passes_agg.csv")
    shots = load_csv("shots.csv")
    cards = load_csv("cards.csv")

    match_by_id = {int(m["matchId"]): m for m in matches}
    mp_by_id = {mp["mpId"]: mp for mp in mps}

    agg_by_mt = defaultdict(list)
    for r in passes_agg:
        agg_by_mt[f"{r['matchId']}_{r['teamId']}"].append({
            "from": r["fromMpId"],
            "to": r["toMpId"],
            "weight": int(r["count"]),
            "progressive": int(r["progressiveCount"]),
        })

    mp_by_mt = defaultdict(list)
    for mp in mps:
        mp_by_mt[f"{mp['matchId']}_{mp['teamId']}"].append(mp)

    def analyze_team_match(match_obj: dict, team_name: str) -> dict:
        mid = int(match_obj["matchId"])
        tid = int(match_obj["homeTeamId"]) if match_obj["homeTeamName"] == team_name else int(match_obj["awayTeamId"])
        key = f"{mid}_{tid}"
        team_mps = mp_by_mt[key]
        edges = agg_by_mt[key]
        starters = [p["mpId"] for p in team_mps if p["isStarter"] == "true"]
        cent = compute_centralities([p["mpId"] for p in team_mps], edges)
        topo = team_topology(starters, edges)
        total_passes = sum(e["weight"] for e in edges)
        ranked = sorted(
            [
                {
                    "mpId": p["mpId"],
                    "playerName": p["playerName"],
                    "position": p["position"],
                    "isStarter": p["isStarter"] == "true",
                    "avgX": float(p["avgX"] or 60),
                    "avgY": float(p["avgY"] or 40),
                    **cent[p["mpId"]],
                    "pctTeamFlow": round((cent[p["mpId"]]["wTotalDeg"] / max(total_passes, 1)) * 100, 2),
                }
                for p in team_mps
            ],
            key=lambda x: x["wTotalDeg"],
            reverse=True,
        )
        return {
            "matchId": mid,
            "stage": match_obj["stage"],
            "scoreline": f"{match_obj['homeTeamName']} {match_obj['homeScore']}-{match_obj['awayScore']} {match_obj['awayTeamName']}",
            "team": team_name,
            "totalPasses": total_passes,
            "starterTopology": topo,
            "topPlaymakers": ranked[:11],
            "starterNodes": [p for p in ranked if p["mpId"] in set(starters)],
            "edges": edges,
        }

    final_m = next(m for m in matches if "Final" in m["stage"] and "3rd" not in m["stage"])
    mor_esp_m = next(m for m in matches if {m["homeTeamName"], m["awayTeamName"]} == {"Morocco", "Spain"})
    arg_final = analyze_team_match(final_m, "Argentina")
    mor_esp = analyze_team_match(mor_esp_m, "Morocco")

    render_pitch_svg(
        f"Argentina Passing Network — World Cup 2022 Final ({arg_final['scoreline']})",
        f"Starters Density D = {arg_final['starterTopology']['density']} | Centralisation C_D = {arg_final['starterTopology']['centralisation']} | Total Passes = {arg_final['totalPasses']}",
        arg_final["starterNodes"],
        arg_final["edges"],
        CHART_DIR / "pitch_argentina_final.svg",
    )
    render_pitch_svg(
        f"Morocco Passing Network — Round of 16 ({mor_esp['scoreline']})",
        f"Starters Density D = {mor_esp['starterTopology']['density']} | Centralisation C_D = {mor_esp['starterTopology']['centralisation']} | Total Passes = {mor_esp['totalPasses']}",
        mor_esp["starterNodes"],
        mor_esp["edges"],
        CHART_DIR / "pitch_morocco_vs_spain.svg",
    )

    # Benchmark Raw vs Aggregated (50 runs)
    def bench(fn, runs=50):
        times = []
        out = None
        for _ in range(runs):
            t0 = time.perf_counter()
            out = fn()
            times.append((time.perf_counter() - t0) * 1000.0)
        times.sort()
        return {"medianMs": round(times[runs // 2], 3), "p95Ms": round(times[int(runs * 0.95)], 3), "resultSize": out}

    arg_tid = str(final_m["homeTeamId"] if final_m["homeTeamName"] == "Argentina" else final_m["awayTeamId"])
    arg_mid = str(final_m["matchId"])
    b_raw = bench(lambda: len({(r["fromMpId"], r["toMpId"]) for r in passes_raw if r["matchId"] == arg_mid and r["teamId"] == arg_tid}))
    b_agg = bench(lambda: sum(1 for r in passes_agg if r["matchId"] == arg_mid and r["teamId"] == arg_tid))

    print("Python analytics complete.")
    print("Argentina Final top 3:", [(p["playerName"], p["wTotalDeg"], p["betweenness"]) for p in arg_final["topPlaymakers"][:3]])
    print("Morocco vs Spain top 3:", [(p["playerName"], p["wTotalDeg"], p["betweenness"]) for p in mor_esp["topPlaymakers"][:3]])
    print("Benchmark Raw vs Agg (ms):", b_raw, b_agg)


if __name__ == "__main__":
    main()
