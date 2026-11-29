// ============================================================================
// Project 34: Football Passing Networks and Team Tactics Analysis
// Bulk Ingestion Script via Neo4j LOAD CSV (from /var/lib/neo4j/import)
// Run AFTER 01_schema_constraints_indexes.cypher
// ============================================================================

// 1. Teams
LOAD CSV WITH HEADERS FROM 'file:///teams.csv' AS row
MERGE (t:Team {teamId: toInteger(row.teamId)})
SET t.name = row.name,
    t.country = row.country;

// 2. Players
LOAD CSV WITH HEADERS FROM 'file:///players.csv' AS row
MERGE (p:Player {playerId: toInteger(row.playerId)})
SET p.name = row.name,
    p.nickname = row.nickname,
    p.country = row.country;

// 3. Matches
LOAD CSV WITH HEADERS FROM 'file:///matches.csv' AS row
MERGE (m:Match {matchId: toInteger(row.matchId)})
SET m.matchDate = date(row.matchDate),
    m.kickOff = row.kickOff,
    m.competition = row.competition,
    m.season = row.season,
    m.stage = row.stage,
    m.stadium = row.stadium,
    m.referee = row.referee,
    m.homeTeamId = toInteger(row.homeTeamId),
    m.homeTeamName = row.homeTeamName,
    m.awayTeamId = toInteger(row.awayTeamId),
    m.awayTeamName = row.awayTeamName,
    m.homeScore = toInteger(row.homeScore),
    m.awayScore = toInteger(row.awayScore);

// 4. PLAYED_IN (Team -> Match)
LOAD CSV WITH HEADERS FROM 'file:///played_in.csv' AS row
MATCH (t:Team {teamId: toInteger(row.teamId)})
MATCH (m:Match {matchId: toInteger(row.matchId)})
MERGE (t)-[r:PLAYED_IN]->(m)
SET r.side = row.side,
    r.score = toInteger(row.score),
    r.formation = row.formation;

// 5. MatchPlayer nodes + APPEARED_AS / FOR_TEAM / IN_MATCH relationships
LOAD CSV WITH HEADERS FROM 'file:///match_players.csv' AS row
CALL {
  WITH row
  MERGE (mp:MatchPlayer {mpId: row.mpId})
  SET mp.matchId = toInteger(row.matchId),
      mp.teamId = toInteger(row.teamId),
      mp.playerId = toInteger(row.playerId),
      mp.playerName = row.playerName,
      mp.fullName = row.fullName,
      mp.teamName = row.teamName,
      mp.jerseyNumber = CASE WHEN row.jerseyNumber <> '' THEN toInteger(row.jerseyNumber) ELSE null END,
      mp.position = row.position,
      mp.isStarter = (row.isStarter = 'true'),
      mp.subOnMinute = CASE WHEN row.subOnMinute <> '' THEN toInteger(row.subOnMinute) ELSE null END,
      mp.subOffMinute = CASE WHEN row.subOffMinute <> '' THEN toInteger(row.subOffMinute) ELSE null END,
      mp.redCardMinute = CASE WHEN row.redCardMinute <> '' THEN toInteger(row.redCardMinute) ELSE null END,
      mp.avgX = CASE WHEN row.avgX <> '' THEN toFloat(row.avgX) ELSE null END,
      mp.avgY = CASE WHEN row.avgY <> '' THEN toFloat(row.avgY) ELSE null END,
      mp.passCount = toInteger(row.passCount),
      mp.passesReceived = toInteger(row.passesReceived)
  WITH mp, row
  MATCH (p:Player {playerId: toInteger(row.playerId)})
  MATCH (t:Team {teamId: toInteger(row.teamId)})
  MATCH (m:Match {matchId: toInteger(row.matchId)})
  MERGE (p)-[:APPEARED_AS]->(mp)
  MERGE (mp)-[:FOR_TEAM]->(t)
  MERGE (mp)-[:IN_MATCH]->(m)
} IN TRANSACTIONS OF 500 ROWS;

// 6. Layer 1: Aggregated Passing Network (PASSED_TO_AGG) — 15,206 edges
LOAD CSV WITH HEADERS FROM 'file:///passes_agg.csv' AS row
CALL {
  WITH row
  MATCH (a:MatchPlayer {mpId: row.fromMpId})
  MATCH (b:MatchPlayer {mpId: row.toMpId})
  MERGE (a)-[r:PASSED_TO_AGG {matchId: toInteger(row.matchId), teamId: toInteger(row.teamId)}]->(b)
  SET r.count = toInteger(row.count),
      r.totalLength = toFloat(row.totalLength),
      r.avgLength = toFloat(row.avgLength),
      r.progressiveCount = toInteger(row.progressiveCount),
      r.underPressureCount = toInteger(row.underPressureCount),
      r.shotAssistCount = toInteger(row.shotAssistCount),
      r.goalAssistCount = toInteger(row.goalAssistCount),
      r.firstMinute = toInteger(row.firstMinute),
      r.lastMinute = toInteger(row.lastMinute)
} IN TRANSACTIONS OF 2000 ROWS;

// 7. Layer 2: Event-Level Passes (PASSED_TO) — 56,346 edges
LOAD CSV WITH HEADERS FROM 'file:///passes_raw.csv' AS row
CALL {
  WITH row
  MATCH (a:MatchPlayer {mpId: row.fromMpId})
  MATCH (b:MatchPlayer {mpId: row.toMpId})
  CREATE (a)-[:PASSED_TO {
    eventId: row.eventId,
    matchId: toInteger(row.matchId),
    teamId: toInteger(row.teamId),
    possession: toInteger(row.possession),
    seqOrder: toInteger(row.seqOrder),
    period: toInteger(row.period),
    minute: toInteger(row.minute),
    second: toInteger(row.second),
    startX: CASE WHEN row.startX <> '' THEN toFloat(row.startX) ELSE null END,
    startY: CASE WHEN row.startY <> '' THEN toFloat(row.startY) ELSE null END,
    endX: CASE WHEN row.endX <> '' THEN toFloat(row.endX) ELSE null END,
    endY: CASE WHEN row.endY <> '' THEN toFloat(row.endY) ELSE null END,
    length: toFloat(row.length),
    outcome: row.outcome,
    passType: row.passType,
    bodyPart: row.bodyPart,
    underPressure: (row.underPressure = 'true'),
    isProgressive: (row.isProgressive = 'true'),
    isShotAssist: (row.isShotAssist = 'true'),
    isGoalAssist: (row.isGoalAssist = 'true')
  }]->(b)
} IN TRANSACTIONS OF 2000 ROWS;

// 8. Shots (Shot nodes + TOOK_SHOT + IN_MATCH)
LOAD CSV WITH HEADERS FROM 'file:///shots.csv' AS row
CALL {
  WITH row
  MERGE (s:Shot {shotId: row.shotId})
  SET s.matchId = toInteger(row.matchId),
      s.teamId = toInteger(row.teamId),
      s.possession = toInteger(row.possession),
      s.seqOrder = toInteger(row.seqOrder),
      s.period = toInteger(row.period),
      s.minute = toInteger(row.minute),
      s.second = toInteger(row.second),
      s.x = CASE WHEN row.x <> '' THEN toFloat(row.x) ELSE null END,
      s.y = CASE WHEN row.y <> '' THEN toFloat(row.y) ELSE null END,
      s.statsbombXg = toFloat(row.statsbombXg),
      s.outcome = row.outcome,
      s.isGoal = (row.isGoal = 'true'),
      s.bodyPart = row.bodyPart,
      s.technique = row.technique,
      s.keyPassId = row.keyPassId
  WITH s, row
  MATCH (mp:MatchPlayer {mpId: row.shooterMpId})
  MATCH (m:Match {matchId: toInteger(row.matchId)})
  MERGE (mp)-[:TOOK_SHOT {possession: toInteger(row.possession), minute: toInteger(row.minute)}]->(s)
  MERGE (s)-[:IN_MATCH]->(m)
} IN TRANSACTIONS OF 500 ROWS;

// 9. Substitutions
LOAD CSV WITH HEADERS FROM 'file:///substitutions.csv' AS row
CALL {
  WITH row
  MERGE (sub:Substitution {subId: row.subId})
  SET sub.matchId = toInteger(row.matchId),
      sub.teamId = toInteger(row.teamId),
      sub.period = toInteger(row.period),
      sub.minute = toInteger(row.minute),
      sub.second = toInteger(row.second),
      sub.reason = row.reason
  WITH sub, row
  MATCH (offMp:MatchPlayer {mpId: row.offMpId})
  MATCH (onMp:MatchPlayer {mpId: row.onMpId})
  MATCH (m:Match {matchId: toInteger(row.matchId)})
  MERGE (offMp)-[:SUBBED_OFF]->(sub)
  MERGE (sub)-[:SUBBED_ON]->(onMp)
  MERGE (sub)-[:IN_MATCH]->(m)
} IN TRANSACTIONS OF 500 ROWS;

// 10. Cards (Yellow, Second Yellow, Red)
LOAD CSV WITH HEADERS FROM 'file:///cards.csv' AS row
CALL {
  WITH row
  MERGE (c:Card {cardId: row.cardId})
  SET c.matchId = toInteger(row.matchId),
      c.teamId = toInteger(row.teamId),
      c.period = toInteger(row.period),
      c.minute = toInteger(row.minute),
      c.second = toInteger(row.second),
      c.cardType = row.cardType,
      c.sourceEventType = row.sourceEventType
  WITH c, row
  MATCH (mp:MatchPlayer {mpId: row.mpId})
  MATCH (m:Match {matchId: toInteger(row.matchId)})
  MERGE (mp)-[:RECEIVED_CARD]->(c)
  MERGE (c)-[:IN_MATCH]->(m)
} IN TRANSACTIONS OF 500 ROWS;
