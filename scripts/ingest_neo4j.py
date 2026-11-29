#!/usr/bin/env python3
"""
Project 34: Football Passing Networks and Team Tactics Analysis
Official Neo4j Python Driver Ingestion & Benchmark Runner.

Usage:
    python scripts/ingest_neo4j.py --uri bolt://localhost:7687 --user neo4j --password football2022
"""
import argparse
import csv
import os
import time
from pathlib import Path
from neo4j import GraphDatabase

PROCESSED_DIR = Path(__file__).resolve().parent.parent / "data" / "processed"
SCHEMA_FILE = Path(__file__).resolve().parent.parent / "cypher" / "01_schema_constraints_indexes.cypher"


def read_csv_rows(filename: str) -> list[dict]:
    with open(PROCESSED_DIR / filename, mode="r", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def batch_write(session, cypher: str, rows: list[dict], batch_size: int = 2000, label: str = ""):
    t0 = time.perf_counter()
    for i in range(0, len(rows), batch_size):
        chunk = rows[i : i + batch_size]
        session.run(cypher, rows=chunk).consume()
    elapsed = time.perf_counter() - t0
    print(f"  [OK] {label:<24} {len(rows):>7,} rows in {elapsed:>6.2f}s ({len(rows)/max(elapsed,1e-6):>9,.0f} rows/s)")
    return elapsed


def apply_schema(session):
    raw = SCHEMA_FILE.read_text(encoding="utf-8")
    statements = [s.strip() for s in raw.split(";") if s.strip() and not s.strip().startswith("//")]
    for stmt in statements:
        lines = [ln for ln in stmt.splitlines() if not ln.strip().startswith("//")]
        clean = "\n".join(lines).strip()
        if clean:
            session.run(clean).consume()
    print(f"  [OK] Applied {len(statements)} constraints and indexes.")


def main():
    parser = argparse.ArgumentParser(description="Ingest StatsBomb World Cup 2022 CSVs into Neo4j.")
    parser.add_argument("--uri", default=os.getenv("NEO4J_URI", "bolt://localhost:7687"))
    parser.add_argument("--user", default=os.getenv("NEO4J_USER", "neo4j"))
    parser.add_argument("--password", default=os.getenv("NEO4J_PASSWORD", "football2022"))
    parser.add_argument("--clear", action="store_true", help="Clear database before loading")
    args = parser.parse_args()

    driver = GraphDatabase.driver(args.uri, auth=(args.user, args.password))
    t_total = time.perf_counter()

    with driver.session() as session:
        if args.clear:
            print("Clearing existing graph...")
            session.run("MATCH (n) CALL { WITH n DETACH DELETE n } IN TRANSACTIONS OF 5000 ROWS").consume()

        print("1. Applying schema constraints & indexes...")
        apply_schema(session)

        print("2. Loading nodes and relationships in batches...")
        batch_write(session, """
            UNWIND $rows AS r
            MERGE (t:Team {teamId: toInteger(r.teamId)})
            SET t.name = r.name, t.country = r.country
        """, read_csv_rows("teams.csv"), label="Teams")

        batch_write(session, """
            UNWIND $rows AS r
            MERGE (p:Player {playerId: toInteger(r.playerId)})
            SET p.name = r.name, p.nickname = r.nickname, p.country = r.country
        """, read_csv_rows("players.csv"), label="Players")

        batch_write(session, """
            UNWIND $rows AS r
            MERGE (m:Match {matchId: toInteger(r.matchId)})
            SET m.matchDate = date(r.matchDate), m.stage = r.stage, m.stadium = r.stadium,
                m.homeTeamId = toInteger(r.homeTeamId), m.homeTeamName = r.homeTeamName,
                m.awayTeamId = toInteger(r.awayTeamId), m.awayTeamName = r.awayTeamName,
                m.homeScore = toInteger(r.homeScore), m.awayScore = toInteger(r.awayScore)
        """, read_csv_rows("matches.csv"), label="Matches")

        batch_write(session, """
            UNWIND $rows AS r
            MATCH (t:Team {teamId: toInteger(r.teamId)})
            MATCH (m:Match {matchId: toInteger(r.matchId)})
            MERGE (t)-[rel:PLAYED_IN]->(m)
            SET rel.side = r.side, rel.score = toInteger(r.score), rel.formation = r.formation
        """, read_csv_rows("played_in.csv"), label="PLAYED_IN")

        batch_write(session, """
            UNWIND $rows AS r
            MERGE (mp:MatchPlayer {mpId: r.mpId})
            SET mp.matchId = toInteger(r.matchId), mp.teamId = toInteger(r.teamId),
                mp.playerId = toInteger(r.playerId), mp.playerName = r.playerName,
                mp.teamName = r.teamName, mp.position = r.position,
                mp.isStarter = (r.isStarter = 'true'),
                mp.subOnMinute = CASE WHEN r.subOnMinute <> '' THEN toInteger(r.subOnMinute) ELSE null END,
                mp.subOffMinute = CASE WHEN r.subOffMinute <> '' THEN toInteger(r.subOffMinute) ELSE null END,
                mp.redCardMinute = CASE WHEN r.redCardMinute <> '' THEN toInteger(r.redCardMinute) ELSE null END,
                mp.avgX = CASE WHEN r.avgX <> '' THEN toFloat(r.avgX) ELSE null END,
                mp.avgY = CASE WHEN r.avgY <> '' THEN toFloat(r.avgY) ELSE null END,
                mp.passCount = toInteger(r.passCount), mp.passesReceived = toInteger(r.passesReceived)
            WITH mp, r
            MATCH (p:Player {playerId: toInteger(r.playerId)})
            MATCH (t:Team {teamId: toInteger(r.teamId)})
            MATCH (m:Match {matchId: toInteger(r.matchId)})
            MERGE (p)-[:APPEARED_AS]->(mp)
            MERGE (mp)-[:FOR_TEAM]->(t)
            MERGE (mp)-[:IN_MATCH]->(m)
        """, read_csv_rows("match_players.csv"), batch_size=500, label="MatchPlayers")

        batch_write(session, """
            UNWIND $rows AS r
            MATCH (a:MatchPlayer {mpId: r.fromMpId})
            MATCH (b:MatchPlayer {mpId: r.toMpId})
            MERGE (a)-[rel:PASSED_TO_AGG {matchId: toInteger(r.matchId), teamId: toInteger(r.teamId)}]->(b)
            SET rel.count = toInteger(r.count), rel.totalLength = toFloat(r.totalLength),
                rel.avgLength = toFloat(r.avgLength), rel.progressiveCount = toInteger(r.progressiveCount),
                rel.underPressureCount = toInteger(r.underPressureCount),
                rel.shotAssistCount = toInteger(r.shotAssistCount),
                rel.goalAssistCount = toInteger(r.goalAssistCount),
                rel.firstMinute = toInteger(r.firstMinute), rel.lastMinute = toInteger(r.lastMinute)
        """, read_csv_rows("passes_agg.csv"), batch_size=2000, label="PASSED_TO_AGG")

        batch_write(session, """
            UNWIND $rows AS r
            MATCH (a:MatchPlayer {mpId: r.fromMpId})
            MATCH (b:MatchPlayer {mpId: r.toMpId})
            CREATE (a)-[:PASSED_TO {
                eventId: r.eventId, matchId: toInteger(r.matchId), teamId: toInteger(r.teamId),
                possession: toInteger(r.possession), seqOrder: toInteger(r.seqOrder),
                period: toInteger(r.period), minute: toInteger(r.minute), second: toInteger(r.second),
                length: toFloat(r.length), outcome: r.outcome, passType: r.passType,
                underPressure: (r.underPressure = 'true'), isProgressive: (r.isProgressive = 'true'),
                isShotAssist: (r.isShotAssist = 'true'), isGoalAssist: (r.isGoalAssist = 'true')
            }]->(b)
        """, read_csv_rows("passes_raw.csv"), batch_size=2000, label="PASSED_TO (raw)")

        batch_write(session, """
            UNWIND $rows AS r
            MERGE (s:Shot {shotId: r.shotId})
            SET s.matchId = toInteger(r.matchId), s.teamId = toInteger(r.teamId),
                s.possession = toInteger(r.possession), s.seqOrder = toInteger(r.seqOrder),
                s.minute = toInteger(r.minute), s.statsbombXg = toFloat(r.statsbombXg),
                s.outcome = r.outcome, s.isGoal = (r.isGoal = 'true')
            WITH s, r
            MATCH (mp:MatchPlayer {mpId: r.shooterMpId})
            MATCH (m:Match {matchId: toInteger(r.matchId)})
            MERGE (mp)-[:TOOK_SHOT {possession: toInteger(r.possession), minute: toInteger(r.minute)}]->(s)
            MERGE (s)-[:IN_MATCH]->(m)
        """, read_csv_rows("shots.csv"), batch_size=500, label="Shots")

        batch_write(session, """
            UNWIND $rows AS r
            MERGE (sub:Substitution {subId: r.subId})
            SET sub.matchId = toInteger(r.matchId), sub.teamId = toInteger(r.teamId),
                sub.minute = toInteger(r.minute), sub.reason = r.reason
            WITH sub, r
            MATCH (offMp:MatchPlayer {mpId: r.offMpId})
            MATCH (onMp:MatchPlayer {mpId: r.onMpId})
            MATCH (m:Match {matchId: toInteger(r.matchId)})
            MERGE (offMp)-[:SUBBED_OFF]->(sub)
            MERGE (sub)-[:SUBBED_ON]->(onMp)
            MERGE (sub)-[:IN_MATCH]->(m)
        """, read_csv_rows("substitutions.csv"), batch_size=500, label="Substitutions")

        batch_write(session, """
            UNWIND $rows AS r
            MERGE (c:Card {cardId: r.cardId})
            SET c.matchId = toInteger(r.matchId), c.teamId = toInteger(r.teamId),
                c.minute = toInteger(r.minute), c.cardType = r.cardType
            WITH c, r
            MATCH (mp:MatchPlayer {mpId: r.mpId})
            MATCH (m:Match {matchId: toInteger(r.matchId)})
            MERGE (mp)-[:RECEIVED_CARD]->(c)
            MERGE (c)-[:IN_MATCH]->(m)
        """, read_csv_rows("cards.csv"), batch_size=500, label="Cards")

    driver.close()
    print(f"\nTotal ingestion time: {time.perf_counter() - t_total:.2f}s")


if __name__ == "__main__":
    main()
