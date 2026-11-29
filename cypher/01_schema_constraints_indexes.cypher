// ============================================================================
// Project 34: Football Passing Networks and Team Tactics Analysis
// Neo4j 5.x Schema: Uniqueness Constraints and Property Indexes
// ============================================================================

// --- 1. Uniqueness Constraints (automatically create backing range indexes) ---
CREATE CONSTRAINT team_id_unique IF NOT EXISTS
FOR (t:Team) REQUIRE t.teamId IS UNIQUE;

CREATE CONSTRAINT player_id_unique IF NOT EXISTS
FOR (p:Player) REQUIRE p.playerId IS UNIQUE;

CREATE CONSTRAINT match_id_unique IF NOT EXISTS
FOR (m:Match) REQUIRE m.matchId IS UNIQUE;

CREATE CONSTRAINT match_player_id_unique IF NOT EXISTS
FOR (mp:MatchPlayer) REQUIRE mp.mpId IS UNIQUE;

CREATE CONSTRAINT shot_id_unique IF NOT EXISTS
FOR (s:Shot) REQUIRE s.shotId IS UNIQUE;

CREATE CONSTRAINT sub_id_unique IF NOT EXISTS
FOR (sub:Substitution) REQUIRE sub.subId IS UNIQUE;

CREATE CONSTRAINT card_id_unique IF NOT EXISTS
FOR (c:Card) REQUIRE c.cardId IS UNIQUE;

// --- 2. Secondary Range Indexes for Frequent Filter & Lookup Properties ---
CREATE INDEX team_name_idx IF NOT EXISTS
FOR (t:Team) ON (t.name);

CREATE INDEX player_name_idx IF NOT EXISTS
FOR (p:Player) ON (p.name);

CREATE INDEX match_stage_idx IF NOT EXISTS
FOR (m:Match) ON (m.stage);

CREATE INDEX mp_match_team_idx IF NOT EXISTS
FOR (mp:MatchPlayer) ON (mp.matchId, mp.teamId);

CREATE INDEX shot_match_goal_idx IF NOT EXISTS
FOR (s:Shot) ON (s.matchId, s.isGoal);

CREATE INDEX card_type_idx IF NOT EXISTS
FOR (c:Card) ON (c.cardType);

// --- 3. Relationship Property Indexes (Neo4j 5.x) ---
CREATE INDEX passed_to_match_team_idx IF NOT EXISTS
FOR ()-[r:PASSED_TO]-() ON (r.matchId, r.teamId);

CREATE INDEX passed_to_possession_idx IF NOT EXISTS
FOR ()-[r:PASSED_TO]-() ON (r.matchId, r.possession);

CREATE INDEX passed_to_agg_match_team_idx IF NOT EXISTS
FOR ()-[r:PASSED_TO_AGG]-() ON (r.matchId, r.teamId);
