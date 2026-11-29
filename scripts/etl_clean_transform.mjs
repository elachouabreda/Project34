#!/usr/bin/env node
/**
 * ETL & Data Quality Pipeline for Project 34 (StatsBomb FIFA World Cup 2022)
 * Reads raw JSON files from data/raw/ and emits Neo4j-ready CSVs in data/processed/
 * plus a full data quality audit (data_quality_report.json).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAW_DIR = path.resolve(__dirname, '../data/raw');
const OUT_DIR = path.resolve(__dirname, '../data/processed');

function csvEscape(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

async function writeCsv(filePath, headers, rows) {
  const lines = [headers.join(',')];
  for (const r of rows) {
    lines.push(headers.map((h) => csvEscape(r[h])).join(','));
  }
  await fs.writeFile(filePath, lines.join('\n') + '\n', 'utf8');
  const stat = await fs.stat(filePath);
  return stat.size;
}

function distToGoal(x, y) {
  // StatsBomb pitch: 120 x 80, attacking goal center at (120, 40)
  return Math.hypot(120 - x, 40 - y);
}

async function main() {
  const t0 = Date.now();
  await fs.mkdir(OUT_DIR, { recursive: true });

  const matchesRaw = JSON.parse(
    await fs.readFile(path.join(RAW_DIR, 'matches_43_106.json'), 'utf8')
  );

  const teamsMap = new Map();
  const playersMap = new Map();
  const matchesRows = [];
  const playedInRows = [];
  const mpMap = new Map(); // mpId -> record
  const mpCoords = new Map(); // mpId -> {sumX, sumY, n}

  const passesRows = [];
  const aggPassesMap = new Map(); // key -> agg record
  const shotsRows = [];
  const subsRows = [];
  const cardsRows = [];

  // Data quality counters
  const dq = {
    totalMatches: matchesRaw.length,
    totalEventsScanned: 0,
    totalPassEvents: 0,
    completedPassesWithRecipient: 0,
    passesDroppedNoRecipient: 0,
    passesDroppedOutcomeNotComplete: 0,
    passesDroppedPenaltyShootoutPeriod5: 0,
    passesDroppedSelfPass: 0,
    passesMissingLocation: 0,
    passesMissingEndLocation: 0,
    playersWithNullNickname: 0,
    shotsTotal: 0,
    shotsPenaltyShootoutPeriod5Excluded: 0,
    goalsOpenPlayOrRegular: 0,
    substitutionsTotal: 0,
    cardsTotal: 0,
    yellowCards: 0,
    secondYellowCards: 0,
    redCards: 0,
    cardsFromFoulCommitted: 0,
    cardsFromBadBehaviour: 0,
    extraTimeMatches: 0,
    penaltyShootoutMatches: 0,
  };

  for (const m of matchesRaw) {
    const matchId = m.match_id;
    const home = m.home_team;
    const away = m.away_team;

    if (!teamsMap.has(home.home_team_id)) {
      teamsMap.set(home.home_team_id, {
        teamId: home.home_team_id,
        name: home.home_team_name,
        country: home.country?.name ?? home.home_team_name,
      });
    }
    if (!teamsMap.has(away.away_team_id)) {
      teamsMap.set(away.away_team_id, {
        teamId: away.away_team_id,
        name: away.away_team_name,
        country: away.country?.name ?? away.away_team_name,
      });
    }

    matchesRows.push({
      matchId,
      matchDate: m.match_date,
      kickOff: m.kick_off ?? '',
      competition: m.competition?.competition_name ?? 'FIFA World Cup',
      season: m.season?.season_name ?? '2022',
      stage: m.competition_stage?.name ?? '',
      stadium: m.stadium?.name ?? '',
      referee: m.referee?.name ?? '',
      homeTeamId: home.home_team_id,
      homeTeamName: home.home_team_name,
      awayTeamId: away.away_team_id,
      awayTeamName: away.away_team_name,
      homeScore: m.home_score,
      awayScore: m.away_score,
    });

    // Load lineups for this match
    const lineups = JSON.parse(
      await fs.readFile(path.join(RAW_DIR, 'lineups', `${matchId}.json`), 'utf8')
    );

    const teamFormations = new Map();

    for (const teamLineup of lineups) {
      const teamId = teamLineup.team_id;
      const teamName = teamLineup.team_name;
      for (const p of teamLineup.lineup) {
        if (!playersMap.has(p.player_id)) {
          if (p.player_nickname === null || p.player_nickname === undefined) {
            dq.playersWithNullNickname++;
          }
          playersMap.set(p.player_id, {
            playerId: p.player_id,
            name: p.player_name,
            nickname: p.player_nickname ?? p.player_name,
            country: p.country?.name ?? '',
          });
        }
        // Only players who actually participated (have positions entry) OR we create MatchPlayer when seen
        const positions = p.positions ?? [];
        if (positions.length > 0) {
          const mpId = `${matchId}_${p.player_id}`;
          const firstPos = positions[0];
          const isStarter = firstPos.start_reason === 'Starting XI';
          mpMap.set(mpId, {
            mpId,
            matchId,
            teamId,
            playerId: p.player_id,
            playerName: p.player_nickname ?? p.player_name,
            fullName: p.player_name,
            teamName,
            jerseyNumber: p.jersey_number ?? '',
            position: firstPos.position ?? 'Unknown',
            isStarter: isStarter ? 'true' : 'false',
            subOnMinute: '',
            subOffMinute: '',
            redCardMinute: '',
            avgX: '',
            avgY: '',
            passCount: 0,
            passesReceived: 0,
          });
          mpCoords.set(mpId, { sumX: 0, sumY: 0, n: 0 });
        }
      }
    }

    // Load events for this match
    const events = JSON.parse(
      await fs.readFile(path.join(RAW_DIR, 'events', `${matchId}.json`), 'utf8')
    );
    dq.totalEventsScanned += events.length;

    let maxPeriod = 2;
    const possessionSeq = new Map(); // possession -> seqOrder counter

    const ensureMp = (playerObj, teamObj, posName) => {
      const mpId = `${matchId}_${playerObj.id}`;
      if (!mpMap.has(mpId)) {
        if (!playersMap.has(playerObj.id)) {
          playersMap.set(playerObj.id, {
            playerId: playerObj.id,
            name: playerObj.name,
            nickname: playerObj.name,
            country: '',
          });
        }
        mpMap.set(mpId, {
          mpId,
          matchId,
          teamId: teamObj.id,
          playerId: playerObj.id,
          playerName: playersMap.get(playerObj.id).nickname,
          fullName: playerObj.name,
          teamName: teamObj.name,
          jerseyNumber: '',
          position: posName ?? 'Unknown',
          isStarter: 'false',
          subOnMinute: '',
          subOffMinute: '',
          redCardMinute: '',
          avgX: '',
          avgY: '',
          passCount: 0,
          passesReceived: 0,
        });
        mpCoords.set(mpId, { sumX: 0, sumY: 0, n: 0 });
      }
      return mpId;
    };

    for (const ev of events) {
      const period = ev.period ?? 1;
      if (period > maxPeriod) maxPeriod = period;
      const typeName = ev.type?.name;

      if (typeName === 'Starting XI' && ev.tactics?.formation) {
        teamFormations.set(ev.team.id, String(ev.tactics.formation));
      }

      // Track player average pitch coordinates from regular-play events with location
      if (period <= 4 && ev.player?.id && Array.isArray(ev.location) && ev.location.length >= 2) {
        const mpId = ensureMp(ev.player, ev.team, ev.position?.name);
        const c = mpCoords.get(mpId);
        c.sumX += ev.location[0];
        c.sumY += ev.location[1];
        c.n += 1;
      }

      // --- PASSES ---
      if (typeName === 'Pass') {
        dq.totalPassEvents++;
        if (period === 5) {
          dq.passesDroppedPenaltyShootoutPeriod5++;
          continue;
        }
        const pass = ev.pass ?? {};
        const outcomeName = pass.outcome?.name ?? 'Complete';

        // Only completed passes with a valid recipient belong in the passing network
        if (outcomeName !== 'Complete') {
          dq.passesDroppedOutcomeNotComplete++;
          continue;
        }
        if (!pass.recipient?.id) {
          dq.passesDroppedNoRecipient++;
          continue;
        }
        if (ev.player.id === pass.recipient.id) {
          dq.passesDroppedSelfPass++;
          continue;
        }

        const startX = Array.isArray(ev.location) ? ev.location[0] : null;
        const startY = Array.isArray(ev.location) ? ev.location[1] : null;
        const endX = Array.isArray(pass.end_location) ? pass.end_location[0] : null;
        const endY = Array.isArray(pass.end_location) ? pass.end_location[1] : null;

        if (startX === null) dq.passesMissingLocation++;
        if (endX === null) dq.passesMissingEndLocation++;

        const fromMpId = ensureMp(ev.player, ev.team, ev.position?.name);
        const toMpId = ensureMp(pass.recipient, ev.team, null);

        const isProgressive =
          startX !== null &&
          endX !== null &&
          distToGoal(startX, startY) - distToGoal(endX, endY) >= 10.0;

        const poss = ev.possession ?? 0;
        const seqOrder = (possessionSeq.get(poss) ?? 0) + 1;
        possessionSeq.set(poss, seqOrder);

        const lengthVal = Number((pass.length ?? 0).toFixed(2));
        const underPressure = Boolean(ev.under_pressure);
        const isShotAssist = Boolean(pass.shot_assist);
        const isGoalAssist = Boolean(pass.goal_assist);

        passesRows.push({
          eventId: ev.id,
          matchId,
          teamId: ev.team.id,
          fromMpId,
          toMpId,
          possession: poss,
          seqOrder,
          period,
          minute: ev.minute,
          second: ev.second,
          startX: startX !== null ? Number(startX.toFixed(1)) : '',
          startY: startY !== null ? Number(startY.toFixed(1)) : '',
          endX: endX !== null ? Number(endX.toFixed(1)) : '',
          endY: endY !== null ? Number(endY.toFixed(1)) : '',
          length: lengthVal,
          outcome: outcomeName,
          passType: pass.type?.name ?? 'Open Play',
          bodyPart: pass.body_part?.name ?? 'Unknown',
          underPressure: underPressure ? 'true' : 'false',
          isProgressive: isProgressive ? 'true' : 'false',
          isShotAssist: isShotAssist ? 'true' : 'false',
          isGoalAssist: isGoalAssist ? 'true' : 'false',
        });

        dq.completedPassesWithRecipient++;
        mpMap.get(fromMpId).passCount += 1;
        mpMap.get(toMpId).passesReceived += 1;

        // Aggregate into Layer 1 PASSED_TO_AGG
        const aggKey = `${fromMpId}__${toMpId}`;
        let agg = aggPassesMap.get(aggKey);
        if (!agg) {
          agg = {
            matchId,
            teamId: ev.team.id,
            fromMpId,
            toMpId,
            count: 0,
            totalLength: 0,
            progressiveCount: 0,
            underPressureCount: 0,
            shotAssistCount: 0,
            goalAssistCount: 0,
            firstMinute: ev.minute,
            lastMinute: ev.minute,
          };
          aggPassesMap.set(aggKey, agg);
        }
        agg.count += 1;
        agg.totalLength += lengthVal;
        if (isProgressive) agg.progressiveCount += 1;
        if (underPressure) agg.underPressureCount += 1;
        if (isShotAssist) agg.shotAssistCount += 1;
        if (isGoalAssist) agg.goalAssistCount += 1;
        if (ev.minute < agg.firstMinute) agg.firstMinute = ev.minute;
        if (ev.minute > agg.lastMinute) agg.lastMinute = ev.minute;
      }

      // --- SHOTS ---
      if (typeName === 'Shot') {
        if (period === 5) {
          dq.shotsPenaltyShootoutPeriod5Excluded++;
          continue;
        }
        dq.shotsTotal++;
        const shot = ev.shot ?? {};
        const outcomeName = shot.outcome?.name ?? 'Unknown';
        const isGoal = outcomeName === 'Goal';
        if (isGoal) dq.goalsOpenPlayOrRegular++;

        const shooterMpId = ensureMp(ev.player, ev.team, ev.position?.name);
        const poss = ev.possession ?? 0;
        const seqOrder = (possessionSeq.get(poss) ?? 0) + 1;
        possessionSeq.set(poss, seqOrder);

        shotsRows.push({
          shotId: ev.id,
          matchId,
          teamId: ev.team.id,
          shooterMpId,
          possession: poss,
          seqOrder,
          period,
          minute: ev.minute,
          second: ev.second,
          x: Array.isArray(ev.location) ? Number(ev.location[0].toFixed(1)) : '',
          y: Array.isArray(ev.location) ? Number(ev.location[1].toFixed(1)) : '',
          statsbombXg: Number((shot.statsbomb_xg ?? 0).toFixed(4)),
          outcome: outcomeName,
          isGoal: isGoal ? 'true' : 'false',
          bodyPart: shot.body_part?.name ?? 'Unknown',
          technique: shot.technique?.name ?? 'Normal',
          keyPassId: shot.key_pass_id ?? '',
        });
      }

      // --- SUBSTITUTIONS ---
      if (typeName === 'Substitution') {
        dq.substitutionsTotal++;
        const sub = ev.substitution ?? {};
        const offMpId = ensureMp(ev.player, ev.team, ev.position?.name);
        const onMpId = sub.replacement?.id
          ? ensureMp(sub.replacement, ev.team, ev.position?.name)
          : '';

        if (mpMap.has(offMpId)) mpMap.get(offMpId).subOffMinute = ev.minute;
        if (onMpId && mpMap.has(onMpId)) mpMap.get(onMpId).subOnMinute = ev.minute;

        subsRows.push({
          subId: ev.id,
          matchId,
          teamId: ev.team.id,
          offMpId,
          onMpId,
          period,
          minute: ev.minute,
          second: ev.second,
          reason: sub.outcome?.name ?? 'Tactical',
        });
      }

      // --- CARDS (stored in BOTH Foul Committed and Bad Behaviour!) ---
      const foulCard = ev.foul_committed?.card?.name;
      const bbCard = ev.bad_behaviour?.card?.name;
      const cardName = foulCard ?? bbCard;
      if (cardName && ev.player?.id) {
        dq.cardsTotal++;
        if (foulCard) dq.cardsFromFoulCommitted++;
        if (bbCard) dq.cardsFromBadBehaviour++;
        if (cardName === 'Yellow Card') dq.yellowCards++;
        else if (cardName === 'Second Yellow') dq.secondYellowCards++;
        else if (cardName === 'Red Card') dq.redCards++;

        const mpId = ensureMp(ev.player, ev.team, ev.position?.name);
        if ((cardName === 'Red Card' || cardName === 'Second Yellow') && mpMap.has(mpId)) {
          mpMap.get(mpId).redCardMinute = ev.minute;
        }

        cardsRows.push({
          cardId: ev.id,
          matchId,
          teamId: ev.team.id,
          mpId,
          period,
          minute: ev.minute,
          second: ev.second,
          cardType: cardName,
          sourceEventType: typeName,
        });
      }
    }

    if (maxPeriod >= 3) dq.extraTimeMatches++;
    if (maxPeriod >= 5) dq.penaltyShootoutMatches++;

    playedInRows.push({
      teamId: home.home_team_id,
      matchId,
      side: 'home',
      score: m.home_score,
      formation: teamFormations.get(home.home_team_id) ?? '',
    });
    playedInRows.push({
      teamId: away.away_team_id,
      matchId,
      side: 'away',
      score: m.away_score,
      formation: teamFormations.get(away.away_team_id) ?? '',
    });
  }

  // Finalize average coordinates on MatchPlayer
  for (const [mpId, mp] of mpMap.entries()) {
    const c = mpCoords.get(mpId);
    if (c && c.n > 0) {
      mp.avgX = Number((c.sumX / c.n).toFixed(2));
      mp.avgY = Number((c.sumY / c.n).toFixed(2));
    }
  }

  // Finalize aggregated passes
  const aggPassesRows = Array.from(aggPassesMap.values()).map((a) => ({
    ...a,
    avgLength: Number((a.totalLength / a.count).toFixed(2)),
    totalLength: Number(a.totalLength.toFixed(2)),
  }));

  // Write CSVs
  const sizes = {};
  sizes.teams = await writeCsv(
    path.join(OUT_DIR, 'teams.csv'),
    ['teamId', 'name', 'country'],
    Array.from(teamsMap.values())
  );
  sizes.players = await writeCsv(
    path.join(OUT_DIR, 'players.csv'),
    ['playerId', 'name', 'nickname', 'country'],
    Array.from(playersMap.values())
  );
  sizes.matches = await writeCsv(
    path.join(OUT_DIR, 'matches.csv'),
    [
      'matchId', 'matchDate', 'kickOff', 'competition', 'season', 'stage',
      'stadium', 'referee', 'homeTeamId', 'homeTeamName', 'awayTeamId',
      'awayTeamName', 'homeScore', 'awayScore',
    ],
    matchesRows
  );
  sizes.played_in = await writeCsv(
    path.join(OUT_DIR, 'played_in.csv'),
    ['teamId', 'matchId', 'side', 'score', 'formation'],
    playedInRows
  );
  sizes.match_players = await writeCsv(
    path.join(OUT_DIR, 'match_players.csv'),
    [
      'mpId', 'matchId', 'teamId', 'playerId', 'playerName', 'fullName',
      'teamName', 'jerseyNumber', 'position', 'isStarter', 'subOnMinute',
      'subOffMinute', 'redCardMinute', 'avgX', 'avgY', 'passCount', 'passesReceived',
    ],
    Array.from(mpMap.values())
  );
  sizes.passes_raw = await writeCsv(
    path.join(OUT_DIR, 'passes_raw.csv'),
    [
      'eventId', 'matchId', 'teamId', 'fromMpId', 'toMpId', 'possession',
      'seqOrder', 'period', 'minute', 'second', 'startX', 'startY', 'endX',
      'endY', 'length', 'outcome', 'passType', 'bodyPart', 'underPressure',
      'isProgressive', 'isShotAssist', 'isGoalAssist',
    ],
    passesRows
  );
  sizes.passes_agg = await writeCsv(
    path.join(OUT_DIR, 'passes_agg.csv'),
    [
      'matchId', 'teamId', 'fromMpId', 'toMpId', 'count', 'totalLength',
      'avgLength', 'progressiveCount', 'underPressureCount', 'shotAssistCount',
      'goalAssistCount', 'firstMinute', 'lastMinute',
    ],
    aggPassesRows
  );
  sizes.shots = await writeCsv(
    path.join(OUT_DIR, 'shots.csv'),
    [
      'shotId', 'matchId', 'teamId', 'shooterMpId', 'possession', 'seqOrder',
      'period', 'minute', 'second', 'x', 'y', 'statsbombXg', 'outcome',
      'isGoal', 'bodyPart', 'technique', 'keyPassId',
    ],
    shotsRows
  );
  sizes.substitutions = await writeCsv(
    path.join(OUT_DIR, 'substitutions.csv'),
    ['subId', 'matchId', 'teamId', 'offMpId', 'onMpId', 'period', 'minute', 'second', 'reason'],
    subsRows
  );
  sizes.cards = await writeCsv(
    path.join(OUT_DIR, 'cards.csv'),
    ['cardId', 'matchId', 'teamId', 'mpId', 'period', 'minute', 'second', 'cardType', 'sourceEventType'],
    cardsRows
  );

  const summary = {
    etlDurationSeconds: Number(((Date.now() - t0) / 1000).toFixed(2)),
    counts: {
      teams: teamsMap.size,
      players: playersMap.size,
      matches: matchesRows.length,
      matchPlayers: mpMap.size,
      passesRaw: passesRows.length,
      passesAgg: aggPassesRows.length,
      aggregationCompressionRatio: Number((passesRows.length / aggPassesRows.length).toFixed(2)),
      shots: shotsRows.length,
      substitutions: subsRows.length,
      cards: cardsRows.length,
    },
    csvBytes: sizes,
    dataQuality: dq,
  };

  await fs.writeFile(
    path.join(OUT_DIR, 'data_quality_report.json'),
    JSON.stringify(summary, null, 2),
    'utf8'
  );

  console.log('=== ETL COMPLETE ===');
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error('ETL failed:', err);
  process.exit(1);
});
