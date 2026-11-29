#!/usr/bin/env python3
"""
ETL & Data Quality Pipeline for Project 34 (StatsBomb FIFA World Cup 2022).
Reads raw JSON files from data/raw/ and emits Neo4j-ready CSVs in data/processed/
plus a full data quality audit (data_quality_report.json).
"""
import csv
import json
import math
import time
from pathlib import Path

RAW_DIR = Path(__file__).resolve().parent.parent / "data" / "raw"
OUT_DIR = Path(__file__).resolve().parent.parent / "data" / "processed"


def dist_to_goal(x: float, y: float) -> float:
    return math.hypot(120.0 - x, 40.0 - y)


def write_csv(file_path: Path, headers: list[str], rows: list[dict]) -> int:
    with open(file_path, mode="w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=headers, extrasaction="ignore")
        writer.writeheader()
        for r in rows:
            writer.writerow({h: ("" if r.get(h) is None else r.get(h)) for h in headers})
    return file_path.stat().st_size


def main():
    t0 = time.perf_counter()
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    matches_raw = json.loads((RAW_DIR / "matches_43_106.json").read_text(encoding="utf-8"))

    teams_map: dict[int, dict] = {}
    players_map: dict[int, dict] = {}
    matches_rows: list[dict] = []
    played_in_rows: list[dict] = []
    mp_map: dict[str, dict] = {}
    mp_coords: dict[str, list[float]] = {}  # [sumX, sumY, n]

    passes_rows: list[dict] = []
    agg_passes_map: dict[str, dict] = {}
    shots_rows: list[dict] = []
    subs_rows: list[dict] = []
    cards_rows: list[dict] = []

    dq = {
        "totalMatches": len(matches_raw),
        "totalEventsScanned": 0,
        "totalPassEvents": 0,
        "completedPassesWithRecipient": 0,
        "passesDroppedNoRecipient": 0,
        "passesDroppedOutcomeNotComplete": 0,
        "passesDroppedPenaltyShootoutPeriod5": 0,
        "passesDroppedSelfPass": 0,
        "passesMissingLocation": 0,
        "passesMissingEndLocation": 0,
        "playersWithNullNickname": 0,
        "shotsTotal": 0,
        "shotsPenaltyShootoutPeriod5Excluded": 0,
        "goalsOpenPlayOrRegular": 0,
        "substitutionsTotal": 0,
        "cardsTotal": 0,
        "yellowCards": 0,
        "secondYellowCards": 0,
        "redCards": 0,
        "cardsFromFoulCommitted": 0,
        "cardsFromBadBehaviour": 0,
        "extraTimeMatches": 0,
        "penaltyShootoutMatches": 0,
    }

    for m in matches_raw:
        match_id = m["match_id"]
        home = m["home_team"]
        away = m["away_team"]

        if home["home_team_id"] not in teams_map:
            teams_map[home["home_team_id"]] = {
                "teamId": home["home_team_id"],
                "name": home["home_team_name"],
                "country": (home.get("country") or {}).get("name", home["home_team_name"]),
            }
        if away["away_team_id"] not in teams_map:
            teams_map[away["away_team_id"]] = {
                "teamId": away["away_team_id"],
                "name": away["away_team_name"],
                "country": (away.get("country") or {}).get("name", away["away_team_name"]),
            }

        matches_rows.append({
            "matchId": match_id,
            "matchDate": m["match_date"],
            "kickOff": m.get("kick_off") or "",
            "competition": (m.get("competition") or {}).get("competition_name", "FIFA World Cup"),
            "season": (m.get("season") or {}).get("season_name", "2022"),
            "stage": (m.get("competition_stage") or {}).get("name", ""),
            "stadium": (m.get("stadium") or {}).get("name", ""),
            "referee": (m.get("referee") or {}).get("name", ""),
            "homeTeamId": home["home_team_id"],
            "homeTeamName": home["home_team_name"],
            "awayTeamId": away["away_team_id"],
            "awayTeamName": away["away_team_name"],
            "homeScore": m["home_score"],
            "awayScore": m["away_score"],
        })

        lineups = json.loads((RAW_DIR / "lineups" / f"{match_id}.json").read_text(encoding="utf-8"))
        team_formations: dict[int, str] = {}

        for team_lineup in lineups:
            tid = team_lineup["team_id"]
            tname = team_lineup["team_name"]
            for p in team_lineup["lineup"]:
                pid = p["player_id"]
                if pid not in players_map:
                    if p.get("player_nickname") is None:
                        dq["playersWithNullNickname"] += 1
                    players_map[pid] = {
                        "playerId": pid,
                        "name": p["player_name"],
                        "nickname": p.get("player_nickname") or p["player_name"],
                        "country": (p.get("country") or {}).get("name", ""),
                    }
                positions = p.get("positions") or []
                if positions:
                    mp_id = f"{match_id}_{pid}"
                    first_pos = positions[0]
                    is_starter = first_pos.get("start_reason") == "Starting XI"
                    mp_map[mp_id] = {
                        "mpId": mp_id,
                        "matchId": match_id,
                        "teamId": tid,
                        "playerId": pid,
                        "playerName": p.get("player_nickname") or p["player_name"],
                        "fullName": p["player_name"],
                        "teamName": tname,
                        "jerseyNumber": p.get("jersey_number", ""),
                        "position": first_pos.get("position", "Unknown"),
                        "isStarter": "true" if is_starter else "false",
                        "subOnMinute": "",
                        "subOffMinute": "",
                        "redCardMinute": "",
                        "avgX": "",
                        "avgY": "",
                        "passCount": 0,
                        "passesReceived": 0,
                    }
                    mp_coords[mp_id] = [0.0, 0.0, 0]

        events = json.loads((RAW_DIR / "events" / f"{match_id}.json").read_text(encoding="utf-8"))
        dq["totalEventsScanned"] += len(events)
        max_period = 2
        possession_seq: dict[int, int] = {}

        def ensure_mp(player_obj: dict, team_obj: dict, pos_name: str | None) -> str:
            pid = player_obj["id"]
            mp_id = f"{match_id}_{pid}"
            if mp_id not in mp_map:
                if pid not in players_map:
                    players_map[pid] = {
                        "playerId": pid,
                        "name": player_obj["name"],
                        "nickname": player_obj["name"],
                        "country": "",
                    }
                mp_map[mp_id] = {
                    "mpId": mp_id,
                    "matchId": match_id,
                    "teamId": team_obj["id"],
                    "playerId": pid,
                    "playerName": players_map[pid]["nickname"],
                    "fullName": player_obj["name"],
                    "teamName": team_obj["name"],
                    "jerseyNumber": "",
                    "position": pos_name or "Unknown",
                    "isStarter": "false",
                    "subOnMinute": "",
                    "subOffMinute": "",
                    "redCardMinute": "",
                    "avgX": "",
                    "avgY": "",
                    "passCount": 0,
                    "passesReceived": 0,
                }
                mp_coords[mp_id] = [0.0, 0.0, 0]
            return mp_id

        for ev in events:
            period = ev.get("period", 1)
            if period > max_period:
                max_period = period
            type_name = (ev.get("type") or {}).get("name")

            if type_name == "Starting XI" and (ev.get("tactics") or {}).get("formation"):
                team_formations[ev["team"]["id"]] = str(ev["tactics"]["formation"])

            loc = ev.get("location")
            if period <= 4 and (ev.get("player") or {}).get("id") and isinstance(loc, list) and len(loc) >= 2:
                mp_id = ensure_mp(ev["player"], ev["team"], (ev.get("position") or {}).get("name"))
                mp_coords[mp_id][0] += loc[0]
                mp_coords[mp_id][1] += loc[1]
                mp_coords[mp_id][2] += 1

            if type_name == "Pass":
                dq["totalPassEvents"] += 1
                if period == 5:
                    dq["passesDroppedPenaltyShootoutPeriod5"] += 1
                    continue
                p_obj = ev.get("pass") or {}
                outcome_name = (p_obj.get("outcome") or {}).get("name", "Complete")
                if outcome_name != "Complete":
                    dq["passesDroppedOutcomeNotComplete"] += 1
                    continue
                recipient = p_obj.get("recipient") or {}
                if not recipient.get("id"):
                    dq["passesDroppedNoRecipient"] += 1
                    continue
                if ev["player"]["id"] == recipient["id"]:
                    dq["passesDroppedSelfPass"] += 1
                    continue

                sx, sy = (loc[0], loc[1]) if isinstance(loc, list) and len(loc) >= 2 else (None, None)
                end_loc = p_obj.get("end_location")
                ex, ey = (end_loc[0], end_loc[1]) if isinstance(end_loc, list) and len(end_loc) >= 2 else (None, None)
                if sx is None:
                    dq["passesMissingLocation"] += 1
                if ex is None:
                    dq["passesMissingEndLocation"] += 1

                from_mp = ensure_mp(ev["player"], ev["team"], (ev.get("position") or {}).get("name"))
                to_mp = ensure_mp(recipient, ev["team"], None)
                is_prog = sx is not None and ex is not None and (dist_to_goal(sx, sy) - dist_to_goal(ex, ey) >= 10.0)

                poss = ev.get("possession", 0)
                seq_order = possession_seq.get(poss, 0) + 1
                possession_seq[poss] = seq_order

                length_val = round(float(p_obj.get("length", 0.0)), 2)
                under_press = bool(ev.get("under_pressure"))
                shot_assist = bool(p_obj.get("shot_assist"))
                goal_assist = bool(p_obj.get("goal_assist"))

                passes_rows.append({
                    "eventId": ev["id"],
                    "matchId": match_id,
                    "teamId": ev["team"]["id"],
                    "fromMpId": from_mp,
                    "toMpId": to_mp,
                    "possession": poss,
                    "seqOrder": seq_order,
                    "period": period,
                    "minute": ev["minute"],
                    "second": ev["second"],
                    "startX": round(sx, 1) if sx is not None else "",
                    "startY": round(sy, 1) if sy is not None else "",
                    "endX": round(ex, 1) if ex is not None else "",
                    "endY": round(ey, 1) if ey is not None else "",
                    "length": length_val,
                    "outcome": outcome_name,
                    "passType": (p_obj.get("type") or {}).get("name", "Open Play"),
                    "bodyPart": (p_obj.get("body_part") or {}).get("name", "Unknown"),
                    "underPressure": "true" if under_press else "false",
                    "isProgressive": "true" if is_prog else "false",
                    "isShotAssist": "true" if shot_assist else "false",
                    "isGoalAssist": "true" if goal_assist else "false",
                })
                dq["completedPassesWithRecipient"] += 1
                mp_map[from_mp]["passCount"] += 1
                mp_map[to_mp]["passesReceived"] += 1

                agg_key = f"{from_mp}__{to_mp}"
                agg = agg_passes_map.get(agg_key)
                if agg is None:
                    agg = {
                        "matchId": match_id,
                        "teamId": ev["team"]["id"],
                        "fromMpId": from_mp,
                        "toMpId": to_mp,
                        "count": 0,
                        "totalLength": 0.0,
                        "progressiveCount": 0,
                        "underPressureCount": 0,
                        "shotAssistCount": 0,
                        "goalAssistCount": 0,
                        "firstMinute": ev["minute"],
                        "lastMinute": ev["minute"],
                    }
                    agg_passes_map[agg_key] = agg
                agg["count"] += 1
                agg["totalLength"] += length_val
                if is_prog:
                    agg["progressiveCount"] += 1
                if under_press:
                    agg["underPressureCount"] += 1
                if shot_assist:
                    agg["shotAssistCount"] += 1
                if goal_assist:
                    agg["goalAssistCount"] += 1
                if ev["minute"] < agg["firstMinute"]:
                    agg["firstMinute"] = ev["minute"]
                if ev["minute"] > agg["lastMinute"]:
                    agg["lastMinute"] = ev["minute"]

            elif type_name == "Shot":
                if period == 5:
                    dq["shotsPenaltyShootoutPeriod5Excluded"] += 1
                    continue
                dq["shotsTotal"] += 1
                sh = ev.get("shot") or {}
                outcome_name = (sh.get("outcome") or {}).get("name", "Unknown")
                is_goal = outcome_name == "Goal"
                if is_goal:
                    dq["goalsOpenPlayOrRegular"] += 1
                shooter_mp = ensure_mp(ev["player"], ev["team"], (ev.get("position") or {}).get("name"))
                poss = ev.get("possession", 0)
                seq_order = possession_seq.get(poss, 0) + 1
                possession_seq[poss] = seq_order
                shots_rows.append({
                    "shotId": ev["id"],
                    "matchId": match_id,
                    "teamId": ev["team"]["id"],
                    "shooterMpId": shooter_mp,
                    "possession": poss,
                    "seqOrder": seq_order,
                    "period": period,
                    "minute": ev["minute"],
                    "second": ev["second"],
                    "x": round(loc[0], 1) if isinstance(loc, list) and len(loc) >= 2 else "",
                    "y": round(loc[1], 1) if isinstance(loc, list) and len(loc) >= 2 else "",
                    "statsbombXg": round(float(sh.get("statsbomb_xg", 0.0)), 4),
                    "outcome": outcome_name,
                    "isGoal": "true" if is_goal else "false",
                    "bodyPart": (sh.get("body_part") or {}).get("name", "Unknown"),
                    "technique": (sh.get("technique") or {}).get("name", "Normal"),
                    "keyPassId": sh.get("key_pass_id", ""),
                })

            elif type_name == "Substitution":
                dq["substitutionsTotal"] += 1
                sub = ev.get("substitution") or {}
                off_mp = ensure_mp(ev["player"], ev["team"], (ev.get("position") or {}).get("name"))
                rep = sub.get("replacement") or {}
                on_mp = ensure_mp(rep, ev["team"], (ev.get("position") or {}).get("name")) if rep.get("id") else ""
                mp_map[off_mp]["subOffMinute"] = ev["minute"]
                if on_mp:
                    mp_map[on_mp]["subOnMinute"] = ev["minute"]
                subs_rows.append({
                    "subId": ev["id"],
                    "matchId": match_id,
                    "teamId": ev["team"]["id"],
                    "offMpId": off_mp,
                    "onMpId": on_mp,
                    "period": period,
                    "minute": ev["minute"],
                    "second": ev["second"],
                    "reason": (sub.get("outcome") or {}).get("name", "Tactical"),
                })

            foul_card = ((ev.get("foul_committed") or {}).get("card") or {}).get("name")
            bb_card = ((ev.get("bad_behaviour") or {}).get("card") or {}).get("name")
            card_name = foul_card or bb_card
            if card_name and (ev.get("player") or {}).get("id"):
                dq["cardsTotal"] += 1
                if foul_card:
                    dq["cardsFromFoulCommitted"] += 1
                if bb_card:
                    dq["cardsFromBadBehaviour"] += 1
                if card_name == "Yellow Card":
                    dq["yellowCards"] += 1
                elif card_name == "Second Yellow":
                    dq["secondYellowCards"] += 1
                elif card_name == "Red Card":
                    dq["redCards"] += 1
                mp_id = ensure_mp(ev["player"], ev["team"], (ev.get("position") or {}).get("name"))
                if card_name in ("Red Card", "Second Yellow"):
                    mp_map[mp_id]["redCardMinute"] = ev["minute"]
                cards_rows.append({
                    "cardId": ev["id"],
                    "matchId": match_id,
                    "teamId": ev["team"]["id"],
                    "mpId": mp_id,
                    "period": period,
                    "minute": ev["minute"],
                    "second": ev["second"],
                    "cardType": card_name,
                    "sourceEventType": type_name,
                })

        if max_period >= 3:
            dq["extraTimeMatches"] += 1
        if max_period >= 5:
            dq["penaltyShootoutMatches"] += 1

        played_in_rows.append({
            "teamId": home["home_team_id"],
            "matchId": match_id,
            "side": "home",
            "score": m["home_score"],
            "formation": team_formations.get(home["home_team_id"], ""),
        })
        played_in_rows.append({
            "teamId": away["away_team_id"],
            "matchId": match_id,
            "side": "away",
            "score": m["away_score"],
            "formation": team_formations.get(away["away_team_id"], ""),
        })

    for mp_id, mp in mp_map.items():
        sx, sy, n = mp_coords[mp_id]
        if n > 0:
            mp["avgX"] = round(sx / n, 2)
            mp["avgY"] = round(sy / n, 2)

    agg_rows = []
    for a in agg_passes_map.values():
        agg_rows.append({
            **a,
            "avgLength": round(a["totalLength"] / a["count"], 2),
            "totalLength": round(a["totalLength"], 2),
        })

    sizes = {
        "teams": write_csv(OUT_DIR / "teams.csv", ["teamId", "name", "country"], list(teams_map.values())),
        "players": write_csv(OUT_DIR / "players.csv", ["playerId", "name", "nickname", "country"], list(players_map.values())),
        "matches": write_csv(
            OUT_DIR / "matches.csv",
            ["matchId", "matchDate", "kickOff", "competition", "season", "stage", "stadium", "referee",
             "homeTeamId", "homeTeamName", "awayTeamId", "awayTeamName", "homeScore", "awayScore"],
            matches_rows,
        ),
        "played_in": write_csv(OUT_DIR / "played_in.csv", ["teamId", "matchId", "side", "score", "formation"], played_in_rows),
        "match_players": write_csv(
            OUT_DIR / "match_players.csv",
            ["mpId", "matchId", "teamId", "playerId", "playerName", "fullName", "teamName", "jerseyNumber",
             "position", "isStarter", "subOnMinute", "subOffMinute", "redCardMinute", "avgX", "avgY", "passCount", "passesReceived"],
            list(mp_map.values()),
        ),
        "passes_raw": write_csv(
            OUT_DIR / "passes_raw.csv",
            ["eventId", "matchId", "teamId", "fromMpId", "toMpId", "possession", "seqOrder", "period",
             "minute", "second", "startX", "startY", "endX", "endY", "length", "outcome", "passType",
             "bodyPart", "underPressure", "isProgressive", "isShotAssist", "isGoalAssist"],
            passes_rows,
        ),
        "passes_agg": write_csv(
            OUT_DIR / "passes_agg.csv",
            ["matchId", "teamId", "fromMpId", "toMpId", "count", "totalLength", "avgLength",
             "progressiveCount", "underPressureCount", "shotAssistCount", "goalAssistCount", "firstMinute", "lastMinute"],
            agg_rows,
        ),
        "shots": write_csv(
            OUT_DIR / "shots.csv",
            ["shotId", "matchId", "teamId", "shooterMpId", "possession", "seqOrder", "period", "minute",
             "second", "x", "y", "statsbombXg", "outcome", "isGoal", "bodyPart", "technique", "keyPassId"],
            shots_rows,
        ),
        "substitutions": write_csv(
            OUT_DIR / "substitutions.csv",
            ["subId", "matchId", "teamId", "offMpId", "onMpId", "period", "minute", "second", "reason"],
            subs_rows,
        ),
        "cards": write_csv(
            OUT_DIR / "cards.csv",
            ["cardId", "matchId", "teamId", "mpId", "period", "minute", "second", "cardType", "sourceEventType"],
            cards_rows,
        ),
    }

    summary = {
        "etlDurationSeconds": round(time.perf_counter() - t0, 2),
        "counts": {
            "teams": len(teams_map),
            "players": len(players_map),
            "matches": len(matches_rows),
            "matchPlayers": len(mp_map),
            "passesRaw": len(passes_rows),
            "passesAgg": len(agg_rows),
            "aggregationCompressionRatio": round(len(passes_rows) / len(agg_rows), 2),
            "shots": len(shots_rows),
            "substitutions": len(subs_rows),
            "cards": len(cards_rows),
        },
        "csvBytes": sizes,
        "dataQuality": dq,
    }
    (OUT_DIR / "data_quality_report.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print("=== ETL COMPLETE ===")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
