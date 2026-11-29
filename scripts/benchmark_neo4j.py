#!/usr/bin/env python3
"""
Project 34: Neo4j Performance Evaluation & Design Comparison Benchmark
Compares:
  1. Model A (Raw event edges PASSED_TO, 56,346 edges) vs
     Model B (Aggregated edges PASSED_TO_AGG, 15,206 edges)
  2. Query execution WITH vs WITHOUT composite indexes (DB hits + latency via PROFILE)

Usage:
    python scripts/benchmark_neo4j.py --uri bolt://localhost:7687 --user neo4j --password football2022
"""
import argparse
import os
import statistics
import time
from neo4j import GraphDatabase


def extract_db_hits(profile) -> int:
    if profile is None:
        return 0
    hits = profile.get("dbHits", 0) or 0
    for child in profile.get("children", []):
        hits += extract_db_hits(child)
    return hits


def bench_query(session, name: str, cypher: str, runs: int = 10):
    latencies = []
    db_hits = 0
    for i in range(runs):
        t0 = time.perf_counter()
        res = session.run(f"PROFILE {cypher}")
        rows = list(res)
        summary = res.consume()
        dt_ms = (time.perf_counter() - t0) * 1000.0
        if i == 0:
            db_hits = extract_db_hits(summary.profile)
        else:
            latencies.append(dt_ms)  # exclude first warmup run
    med = statistics.median(latencies)
    p95 = sorted(latencies)[int(len(latencies) * 0.95) - 1]
    print(f"  {name:<48} | median={med:>7.2f} ms | p95={p95:>7.2f} ms | dbHits={db_hits:>8,} | rows={len(rows)}")
    return {"name": name, "median_ms": med, "p95_ms": p95, "db_hits": db_hits, "rows": len(rows)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--uri", default=os.getenv("NEO4J_URI", "bolt://localhost:7687"))
    parser.add_argument("--user", default=os.getenv("NEO4J_USER", "neo4j"))
    parser.add_argument("--password", default=os.getenv("NEO4J_PASSWORD", "football2022"))
    args = parser.parse_args()

    driver = GraphDatabase.driver(args.uri, auth=(args.user, args.password))
    with driver.session() as session:
        print("=== Benchmark 1: Raw PASSED_TO vs Aggregated PASSED_TO_AGG ===")
        q_raw = """
            MATCH (a:MatchPlayer)-[r:PASSED_TO]->(b:MatchPlayer)
            WHERE a.matchId = 3869685 AND a.teamName = 'Argentina'
            RETURN a.playerName, b.playerName, count(r) AS passes
            ORDER BY passes DESC
        """
        q_agg = """
            MATCH (a:MatchPlayer)-[r:PASSED_TO_AGG]->(b:MatchPlayer)
            WHERE a.matchId = 3869685 AND a.teamName = 'Argentina'
            RETURN a.playerName, b.playerName, r.count AS passes
            ORDER BY passes DESC
        """
        bench_query(session, "Q1 on Raw PASSED_TO (56,346 edges)", q_raw)
        bench_query(session, "Q1 on Aggregated PASSED_TO_AGG (15,206 edges)", q_agg)

        print("\n=== Benchmark 2: Tournament-Wide Weighted Degree (Raw vs Aggregated) ===")
        q_deg_raw = """
            MATCH (p:Player)-[:APPEARED_AS]->(mp:MatchPlayer)-[r:PASSED_TO]->()
            RETURN p.nickname, count(r) AS passes ORDER BY passes DESC LIMIT 15
        """
        q_deg_agg = """
            MATCH (p:Player)-[:APPEARED_AS]->(mp:MatchPlayer)-[r:PASSED_TO_AGG]->()
            RETURN p.nickname, sum(r.count) AS passes ORDER BY passes DESC LIMIT 15
        """
        bench_query(session, "Tournament Top Passers (Raw PASSED_TO)", q_deg_raw)
        bench_query(session, "Tournament Top Passers (Agg PASSED_TO_AGG)", q_deg_agg)

        print("\n=== Benchmark 3: Index Impact (MatchPlayer Lookup) ===")
        q_lookup = """
            MATCH (mp:MatchPlayer {matchId: 3869685, teamId: 779})-[r:PASSED_TO_AGG]->(b:MatchPlayer)
            RETURN mp.playerName, b.playerName, r.count
        """
        bench_query(session, "MatchPlayer lookup WITH composite index", q_lookup)
        session.run("DROP INDEX mp_match_team_idx IF EXISTS").consume()
        bench_query(session, "MatchPlayer lookup WITHOUT composite index", q_lookup)
        session.run("CREATE INDEX mp_match_team_idx IF NOT EXISTS FOR (mp:MatchPlayer) ON (mp.matchId, mp.teamId)").consume()

    driver.close()


if __name__ == "__main__":
    main()
