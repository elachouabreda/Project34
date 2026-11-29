// ============================================================================
// Project 34: Football Passing Networks and Team Tactics Analysis
// Complete Suite of 12 Cypher Queries (Neo4j 5.x + GDS)
// ============================================================================

// ----------------------------------------------------------------------------
// Q1: Team Passing Network for a Specific Match (Aggregated Layer)
// Example: Argentina in the Final (matchId = 3869685, teamName = 'Argentina')
// Workload: Read-heavy, high frequency (match dashboard), target < 50 ms
// ----------------------------------------------------------------------------
MATCH (a:MatchPlayer)-[r:PASSED_TO_AGG]->(b:MatchPlayer)
WHERE a.matchId = 3869685 AND a.teamName = 'Argentina' AND r.count >= 3
RETURN a.playerName AS passer, a.position AS passerPos, a.avgX AS fromX, a.avgY AS fromY,
       b.playerName AS receiver, b.position AS receiverPos, b.avgX AS toX, b.avgY AS toY,
       r.count AS passes, r.avgLength AS avgLen, r.progressiveCount AS progressive
ORDER BY passes DESC;

// ----------------------------------------------------------------------------
// Q2: Weighted Degree Centrality (In, Out, Total) to Find Key Playmakers
// Workload: Read-heavy, high frequency, target < 50 ms
// ----------------------------------------------------------------------------
MATCH (p:MatchPlayer)
WHERE p.matchId = 3869685 AND p.teamName = 'Argentina'
OPTIONAL MATCH (p)-[outR:PASSED_TO_AGG]->()
OPTIONAL MATCH ()-[inR:PASSED_TO_AGG]->(p)
WITH p,
     coalesce(sum(DISTINCT outR.count), 0) AS weightedOutDegree,
     coalesce(sum(DISTINCT inR.count), 0) AS weightedInDegree,
     count(DISTINCT outR) AS uniqueTargets,
     count(DISTINCT inR) AS uniqueSources
RETURN p.playerName AS player,
       p.position AS position,
       weightedOutDegree,
       weightedInDegree,
       (weightedOutDegree + weightedInDegree) AS totalWeightedDegree,
       uniqueTargets,
       uniqueSources
ORDER BY totalWeightedDegree DESC;

// ----------------------------------------------------------------------------
// Q3: Betweenness & Closeness Centrality via Neo4j Graph Data Science (GDS)
// Identifies tactical bottlenecks and central connectors in a match network
// Workload: Read-heavy analytical, medium frequency, target < 200 ms
// ----------------------------------------------------------------------------
// Step 3a: Project the team's match passing network into GDS memory
MATCH (source:MatchPlayer)-[r:PASSED_TO_AGG]->(target:MatchPlayer)
WHERE source.matchId = 3869685 AND source.teamName = 'Argentina'
WITH gds.graph.project(
  'wc2022_final_arg',
  source,
  target,
  { relationshipProperties: { weight: toFloat(r.count), invWeight: 1.0 / toFloat(r.count) } }
) AS g
RETURN g.graphName, g.nodeCount, g.relationshipCount;

// Step 3b: Compute Betweenness Centrality (using inverse pass count as distance)
CALL gds.betweenness.stream('wc2022_final_arg', {
  relationshipWeightProperty: 'invWeight'
})
YIELD nodeId, score
WITH gds.util.asNode(nodeId) AS mp, score
RETURN mp.playerName AS player, mp.position AS position, round(score, 3) AS betweenness
ORDER BY betweenness DESC;

// Step 3c: Drop GDS projection to free RAM
CALL gds.graph.drop('wc2022_final_arg', false);

// ----------------------------------------------------------------------------
// Q4: Variable-Length Pass Sequences Ending in a Goal (2 to 5 Passes)
// Enforces same possession & strict chronological order (seqOrder)
// Workload: Read-heavy tactical scouting, medium frequency, target < 300 ms
// ----------------------------------------------------------------------------
MATCH p = (start:MatchPlayer)-[r:PASSED_TO*2..5]->(shooter:MatchPlayer)-[:TOOK_SHOT]->(s:Shot {isGoal: true})
WHERE all(rel IN r WHERE rel.matchId = s.matchId AND rel.possession = s.possession)
  AND all(i IN range(0, size(r) - 2) WHERE r[i].seqOrder + 1 = r[i+1].seqOrder)
  AND r[-1].seqOrder + 1 = s.seqOrder
MATCH (m:Match {matchId: s.matchId})
RETURN m.stage AS stage,
       m.homeTeamName + ' vs ' + m.awayTeamName AS match,
       s.minute AS minute,
       shooter.teamName AS team,
       [n IN nodes(p)[0..-1] | n.playerName] AS passSequence,
       length(p) - 1 AS passCount,
       s.statsbombXg AS xG
ORDER BY passCount DESC, xG DESC
LIMIT 20;

// ----------------------------------------------------------------------------
// Q5: Most Frequent 2-Pass and 3-Pass Tactical Combinations Leading to Shots
// Workload: Read-heavy scouting analytics, low-medium frequency
// ----------------------------------------------------------------------------
MATCH (p1:MatchPlayer)-[r1:PASSED_TO]->(p2:MatchPlayer)-[r2:PASSED_TO]->(shooter:MatchPlayer)-[:TOOK_SHOT]->(s:Shot)
WHERE r1.matchId = s.matchId AND r2.matchId = s.matchId
  AND r1.possession = s.possession AND r2.possession = s.possession
  AND r1.seqOrder + 1 = r2.seqOrder AND r2.seqOrder + 1 = s.seqOrder
RETURN shooter.teamName AS team,
       p1.playerName + ' -> ' + p2.playerName + ' -> ' + shooter.playerName AS combo,
       count(DISTINCT s) AS shotsGenerated,
       sum(CASE WHEN s.isGoal THEN 1 ELSE 0 END) AS goals,
       round(sum(s.statsbombXg), 3) AS totalXg
ORDER BY shotsGenerated DESC, totalXg DESC
LIMIT 15;

// ----------------------------------------------------------------------------
// Q6: Team Passing Network Density & Degree Centralisation Across Matches
// Compares tactical styles between teams or across matches for the same team
// Density D = |E| / (|V| * (|V| - 1)); Freeman Centralisation C_D
// Workload: Read-heavy analytical, medium frequency
// ----------------------------------------------------------------------------
MATCH (m:Match)<-[:IN_MATCH]-(mp:MatchPlayer)-[:FOR_TEAM]->(t:Team)
WHERE mp.isStarter = true
WITH m, t, collect(mp) AS starters
WITH m, t, starters, size(starters) AS V
UNWIND starters AS a
OPTIONAL MATCH (a)-[r:PASSED_TO_AGG]->(b:MatchPlayer)
WHERE b IN starters
WITH m, t, V, a, count(r) AS outDeg, coalesce(sum(r.count), 0) AS outPasses
WITH m, t, V,
     sum(outDeg) AS E,
     sum(outPasses) AS totalPasses,
     collect(outPasses) AS passList,
     max(outPasses) AS maxPasses
WITH m, t, V, E, totalPasses, maxPasses,
     reduce(s = 0.0, x IN passList | s + (maxPasses - x)) AS sumDiff
RETURN t.name AS team,
       m.matchId AS matchId,
       m.stage AS stage,
       m.homeTeamName + ' ' + m.homeScore + '-' + m.awayScore + ' ' + m.awayTeamName AS scoreline,
       V AS starters,
       E AS directedEdges,
       totalPasses,
       round(toFloat(E) / (V * (V - 1)), 4) AS density,
       round(CASE WHEN totalPasses > 0 THEN sumDiff / ((V - 1) * maxPasses) ELSE 0.0 END, 4) AS freemanCentralisation
ORDER BY density DESC;

// ----------------------------------------------------------------------------
// Q7: Effect of a Substitution on a Team's Passing Network (Before vs After)
// Example: Argentina vs France Final (matchId = 3869685) — France's 41st-min
// double tactical substitution (Giroud & Dembele OFF -> Thuram & Kolo Muani ON)
// Workload: Read-heavy tactical review, medium frequency
// ----------------------------------------------------------------------------
MATCH (offMp:MatchPlayer)-[:SUBBED_OFF]->(sub:Substitution)-[:SUBBED_ON]->(onMp:MatchPlayer)
WHERE sub.matchId = 3869685 AND offMp.teamName = 'France' AND sub.minute = 40
WITH sub.matchId AS mid, sub.teamId AS tid, sub.minute AS subMin
MATCH (a:MatchPlayer)-[r:PASSED_TO]->(b:MatchPlayer)
WHERE r.matchId = mid AND r.teamId = tid
WITH CASE WHEN r.minute < subMin THEN 'Before Sub' ELSE 'After Sub' END AS phase,
     r, a, b
RETURN phase,
       count(r) AS totalPasses,
       count(DISTINCT [a.mpId, b.mpId]) AS uniqueLinks,
       round(avg(r.length), 2) AS avgPassLength,
       round(100.0 * sum(CASE WHEN r.isProgressive THEN 1 ELSE 0 END) / count(r), 2) AS progressivePct,
       round(100.0 * sum(CASE WHEN r.underPressure THEN 1 ELSE 0 END) / count(r), 2) AS underPressurePct
ORDER BY phase DESC;

// ----------------------------------------------------------------------------
// Q8: Effect of a Red Card on a Team's Passing Network (Before vs After)
// Automatically finds every red card / second yellow and compares metrics
// Workload: Read-heavy tactical review, low-medium frequency
// ----------------------------------------------------------------------------
MATCH (mp:MatchPlayer)-[:RECEIVED_CARD]->(c:Card)-[:IN_MATCH]->(m:Match)
WHERE c.cardType IN ['Red Card', 'Second Yellow']
WITH m, mp, c
MATCH (a:MatchPlayer)-[r:PASSED_TO]->(b:MatchPlayer)
WHERE r.matchId = m.matchId AND r.teamId = mp.teamId
WITH m, mp.playerName AS sentOffPlayer, mp.teamName AS team, c.cardType AS cardType, c.minute AS cardMin,
     CASE WHEN r.minute < c.minute THEN 'Before Red Card' ELSE 'After Red Card' END AS phase,
     r, a, b
RETURN m.matchId AS matchId,
       m.homeTeamName + ' vs ' + m.awayTeamName AS match,
       team,
       sentOffPlayer,
       cardType,
       cardMin,
       phase,
       count(r) AS completedPasses,
       count(DISTINCT [a.mpId, b.mpId]) AS uniqueLinks,
       round(avg(r.length), 2) AS avgPassLength,
       round(100.0 * sum(CASE WHEN r.isProgressive THEN 1 ELSE 0 END) / count(r), 2) AS progressivePct
ORDER BY m.matchId, phase DESC;

// ----------------------------------------------------------------------------
// Q9: Top Tournament Passing Duos (Cross-Match Aggregation via :Player)
// Workload: Read-heavy tournament overview, medium frequency
// ----------------------------------------------------------------------------
MATCH (p1:Player)-[:APPEARED_AS]->(mp1:MatchPlayer)-[r:PASSED_TO_AGG]->(mp2:MatchPlayer)<-[:APPEARED_AS]-(p2:Player)
WHERE p1.playerId < p2.playerId
OPTIONAL MATCH (mp2)-[rRev:PASSED_TO_AGG]->(mp1)
WITH p1, p2, mp1.teamName AS team,
     sum(r.count) AS p1ToP2,
     coalesce(sum(rRev.count), 0) AS p2ToP1,
     count(DISTINCT mp1.matchId) AS matchesTogether
RETURN team,
       p1.nickname AS playerA,
       p2.nickname AS playerB,
       matchesTogether,
       p1ToP2,
       p2ToP1,
       (p1ToP2 + p2ToP1) AS totalMutualPasses
ORDER BY totalMutualPasses DESC
LIMIT 15;

// ----------------------------------------------------------------------------
// Q10: Pressing / Bottleneck Simulation — Impact of Neutralizing a Playmaker
// Analogous to TP 5 Part E.4 (removing a bottleneck vertex)
// Workload: Read-heavy match preparation, medium frequency
// ----------------------------------------------------------------------------
MATCH (a:MatchPlayer)-[r:PASSED_TO_AGG]->(b:MatchPlayer)
WHERE a.matchId = 3869685 AND a.teamName = 'Argentina'
WITH sum(r.count) AS teamTotalPasses, sum(r.shotAssistCount) AS teamShotAssists
MATCH (target:MatchPlayer {matchId: 3869685, teamName: 'Argentina'})
OPTIONAL MATCH (target)-[outR:PASSED_TO_AGG]->()
OPTIONAL MATCH ()-[inR:PASSED_TO_AGG]->(target)
WITH target, teamTotalPasses, teamShotAssists,
     coalesce(sum(DISTINCT outR.count), 0) + coalesce(sum(DISTINCT inR.count), 0) AS involvedPasses,
     coalesce(sum(DISTINCT outR.shotAssistCount), 0) AS shotAssists
RETURN target.playerName AS player,
       target.position AS position,
       involvedPasses,
       round(100.0 * involvedPasses / teamTotalPasses, 2) AS pctOfTeamPassFlow,
       shotAssists
ORDER BY pctOfTeamPassFlow DESC
LIMIT 10;

// ----------------------------------------------------------------------------
// Q11: Progressive & Under-Pressure Passing Leaders (Tournament-Wide)
// Workload: Read-heavy scouting, medium frequency
// ----------------------------------------------------------------------------
MATCH (p:Player)-[:APPEARED_AS]->(mp:MatchPlayer)-[r:PASSED_TO_AGG]->()
WITH p, mp.teamName AS team,
     count(DISTINCT mp.matchId) AS matches,
     sum(r.count) AS totalPasses,
     sum(r.progressiveCount) AS progressivePasses,
     sum(r.underPressureCount) AS underPressurePasses,
     sum(r.shotAssistCount) AS shotAssists
WHERE totalPasses >= 150
RETURN p.nickname AS player,
       team,
       matches,
       totalPasses,
       progressivePasses,
       round(100.0 * progressivePasses / totalPasses, 2) AS progressivePct,
       underPressurePasses,
       shotAssists
ORDER BY progressivePasses DESC
LIMIT 15;

// ----------------------------------------------------------------------------
// Q12: Live Match Event Write — Atomic Dual-Layer Pass Ingestion
// Writes raw PASSED_TO event AND increments PASSED_TO_AGG in one transaction
// Workload: Write-heavy during live match telemetry (~10-20 passes/min/match)
// ----------------------------------------------------------------------------
// Parameters: $eventId, $matchId, $teamId, $fromMpId, $toMpId, $possession,
//             $seqOrder, $period, $minute, $second, $length, $isProgressive
MATCH (a:MatchPlayer {mpId: $fromMpId}), (b:MatchPlayer {mpId: $toMpId})
CREATE (a)-[:PASSED_TO {
  eventId: $eventId, matchId: $matchId, teamId: $teamId,
  possession: $possession, seqOrder: $seqOrder, period: $period,
  minute: $minute, second: $second, length: $length,
  outcome: 'Complete', isProgressive: $isProgressive
}]->(b)
MERGE (a)-[agg:PASSED_TO_AGG {matchId: $matchId, teamId: $teamId}]->(b)
ON CREATE SET agg.count = 1,
              agg.totalLength = $length,
              agg.avgLength = $length,
              agg.progressiveCount = CASE WHEN $isProgressive THEN 1 ELSE 0 END,
              agg.firstMinute = $minute,
              agg.lastMinute = $minute
ON MATCH SET  agg.count = agg.count + 1,
              agg.totalLength = agg.totalLength + $length,
              agg.avgLength = (agg.totalLength + $length) / (agg.count + 1),
              agg.progressiveCount = agg.progressiveCount + CASE WHEN $isProgressive THEN 1 ELSE 0 END,
              agg.lastMinute = CASE WHEN $minute > agg.lastMinute THEN $minute ELSE agg.lastMinute END
RETURN agg.count AS updatedPairCount;
