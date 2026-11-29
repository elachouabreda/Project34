# Project 34 — Oral Presentation Slides (5 Minutes + 5 Minutes Q&A)
**Football Passing Networks and Team Tactics Analysis (Neo4j Graph Database)**

---

## Slide 1 — Title Slide (20 sec)
- **Title:** Project 34: Football Passing Networks & Team Tactics Analysis
- **Database:** Graph Database — Neo4j Community Edition 5.26 (Cypher + GDS)
- **Dataset:** StatsBomb Open Data — FIFA World Cup 2022 (64 matches, 234,637 events)
- **Team:** *[Names of Group Members]* — UIR ESIN, NoSQL Databases (2026–2027)

---

## Slide 2 — Problem & Query-Driven Requirements (40 sec)
- **Business Problem:** Box-score stats lose *who connects to whom*, *how plays build to shots*, and *how substitutions or red cards break team structure*.
- **Why Graph (Neo4j)?**
  - Index-free adjacency → fast multi-hop traversals (`[:PASSED_TO*2..5]`) without recursive SQL self-joins.
  - Native weighted centrality (Degree, Betweenness, Closeness) via GDS.
- **12 Core Queries:** Match passing networks (Q1), playmakers (Q2–Q3), pass-to-goal chains (Q4–Q5), team style density/centralisation (Q6), substitution & red-card impact (Q7–Q8), tournament duos & pressing bottlenecks (Q9–Q11), live pass writes (Q12).

---

## Slide 3 — Data Source & Data-Quality Audit (35 sec)
- **Source:** StatsBomb Open Data — FIFA World Cup 2022 (64 matches, 191.83 MB JSON).
- **Cleaned Graph Size:** 32 Teams, 829 Players, 64 Matches, 1,998 MatchPlayers, **56,346** raw passes → **15,206** aggregated pass links, 1,453 Shots, 587 Subs, 228 Cards.
- **Key Data-Quality Fixes:**
  - Dropped 12,169 incomplete/out passes (17.8%) and 41 period-5 shootout shots.
  - Coalesced 494 null player nicknames (59.6%).
  - Unified cards across `Foul Committed` (184) and `Bad Behaviour` (44 — 19.3%!).

---

## Slide 4 — Data Model & Key Design Decisions (55 sec)
- **4-Step Course Method:** Queries → Entities → Directed Relations → Graph Metrics.
- **Two Crucial Design Decisions:**
  1. **`MatchPlayer` Scoping Node:** Isolates each match's subgraph, stores per-match `(avgX, avgY)`, prevents cross-match path leakage (rejected direct `Player-[:PASSED_TO]->Player`).
  2. **Hybrid Dual-Layer Edges:**
     - `PASSED_TO_AGG` (15,206 edges): fast centrality, density, dashboards (**3.71× fewer edges, 9.26× smaller**).
     - `PASSED_TO` (56,346 edges, with `possession` + `seqOrder`): exact chronological pass-to-goal paths and temporal sub/red-card slicing.
- **Indexes:** 7 uniqueness constraints + composite index on `MatchPlayer(matchId, teamId)`.

---

## Slide 5 — Live Demo / Key Tactical Insights (1 min 15 sec)
- **Playmakers (Degree vs. Betweenness):**
  - *Argentina Final:* Enzo Fernandez (W-Deg **163**, Betw **0.354**) & Otamendi (Betw **0.363**) bridged play; Messi (W-Deg 109, Betw 0.077) was final-third terminal.
  - *Morocco vs. Spain:* Ounahi led both (W-Deg **72**, Betw **0.235**); Amrabat had **4× higher betweenness** than Ziyech (0.201 vs 0.050) despite fewer passes.
- **Pass-to-Goal Chains:** Longest = England vs Iran (**35 passes**, Grealish); Morocco's QF winner vs Portugal = **15-pass chain** ending with En-Nesyri!
- **Top Shot Combo:** `Mbappé → Thuram → Mbappé` (**3 shots, 2 goals**).

---

## Slide 6 — Tactical Comparisons: Style, Subs & Red Cards (45 sec)
- **Team Styles:** Spain = 709.5 passes/match, high centralisation (0.572 around Rodri), lowest verticality (16.0%); Morocco = compact block, **31.5% progressive passes vs Portugal**, doubling to 444 passes when chasing France.
- **Substitution Impact (France 41' Double Sub in Final):** Tempo **+37.2%** (`2.90 → 3.98 passes/min`), density `0.518 → 0.576`.
- **Red Card Impact (Wales vs Iran, Hennessey 83'):** Tempo **-73%** (`5.00 → 1.35 passes/min`), density `0.571 → 0.200`, pass length `+38%` (`20.6 → 28.5 m`).

---

## Slide 7 — Performance, Scaling & Limitations (30 sec)
- **Model A (Raw) vs. Model B (Aggregated):** **17.5× faster** match network scan (`5.57 ms → 0.32 ms`), **< 0.01 ms** with index; **9.2× faster** tournament degree.
- **Scaling to Millions of Passes:** 3-tier aggregation (match-agg, 15-min buckets, season rollup) + archive raw non-shot passes.
- **Distribution & CAP:** Vertical scaling first (min-cut problem); natural sharding by Competition/Season (zero cross-shard match edges); **CP** Raft writes + eventually consistent Read Replicas.
- **Limitations:** On-ball events only (no optical tracking); static match coordinates.

---

## Anticipated Q&A Cheat Sheet (For the 5-Minute Defense)
1. **Why not store this in PostgreSQL?** Variable-length pass sequences (`*2..5`) require recursive CTE self-joins whose cost grows sharply with hop depth, and SQL lacks native betweenness/closeness graph algorithms.
2. **Why create `MatchPlayer` instead of linking `Player` directly?** Linking `Player` directly mixes multiple matches onto one node—causing variable-length paths to jump across matches and preventing per-match `(avgX, avgY)` storage.
3. **What is the difference between Degree and Betweenness in your results?** Degree counts pass volume (Ziyech = 58 > Amrabat = 50), while Betweenness measures how often a player lies on shortest paths between teammates (Amrabat = 0.201 vs Ziyech = 0.050)—revealing structural bottlenecks.
4. **Why doesn't Cypher loop forever on passing cycles (A → B → A)?** Neo4j enforces relationship uniqueness per pattern match by default (an edge cannot be traversed twice in the same path), and our `seqOrder` monotonicity constraint guarantees strict forward time progression.
5. **How would you handle 20 million passes across 10 seasons?** Keep `PASSED_TO_AGG` (3.7× smaller) and `PASSED_TO_SEASON` (67× smaller) in hot Neo4j memory, shard cleanly by Competition/Season, and retain raw `PASSED_TO` edges only for the active season or shot-ending possessions.
