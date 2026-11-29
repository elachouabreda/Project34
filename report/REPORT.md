# Project 34 — Football Passing Networks and Team Tactics Analysis

**Database Family:** Graph Database — **Neo4j Community Edition 5.26 (Cypher & Graph Data Science)**  
**Course:** NoSQL Databases — Academic Year 2026–2027  
**Institution:** Université Internationale de Rabat (UIR) — École Supérieure d'Informatique et du Numérique (ESIN)  
**Instructor:** Prof. Anas Knari (`anas.knari@uir.ac.ma`)  
**Dataset:** StatsBomb Open Data — FIFA World Cup 2022 (64 matches, 234,637 raw events, 56,346 completed passes)  
**Group Members:** *[Student 1 Name]*, *[Student 2 Name]*, *[Student 3 Name]*, *[Student 4 Name]*

---

## 1. Introduction and Context

Modern football clubs rely heavily on tactical analytics to evaluate how teams progress the ball, who orchestrates possession, which passing combinations generate high-quality shots, and how tactical disruptions (substitutions or red cards) alter team structure. Traditional box-score tables (total passes, completion percentage, shots) flatten a match into independent player statistics and completely lose the **relational topology** of the team: *who passes to whom, how often, in what order, and which players act as structural bridges*.

Representing a football match as a **directed, weighted property graph**—where players are vertices and passes are directed edges carrying spatial, temporal, and tactical properties—unlocks graph-theoretic analysis directly inside the database.

### Target Users
1. **Head Coach & Tactical Analysts:** Inspect match passing networks, identify key playmakers (weighted degree) and structural connectors (betweenness centrality), and evaluate the tactical impact of substitutions.
2. **Opposition Scouts:** Detect recurring 2-to-5 pass sequences ending in shots or goals, and simulate pressing/marking out an opponent's central bottleneck player.
3. **Sporting Director & Recruitment Analysts:** Compare team tactical profiles across a tournament (network density vs. centralisation) and track progressive, press-resistant passers across matches.

### Project Objectives
- Apply the four-step **"queries drive design"** graph methodology taught in the course to build a Neo4j database for StatsBomb Open Data.
- Implement a reproducible ETL pipeline that cleans, audits, and loads all 64 matches of the **FIFA World Cup 2022**.
- Implement 12 analytical and operational Cypher queries covering centrality, variable-length pass-to-goal paths, team style comparison, substitution impact, red-card impact, and live pass ingestion.
- Evaluate storage and query performance across two graph representations (raw event edges vs. aggregated passing edges) and analyze how the architecture scales to millions of passes in a distributed deployment.

---

## 2. Requirements Analysis (Queries Drive Design)

Following the course design principle (*"a graph model is judged by the questions it lets you answer"*), we specify **12 core queries and operations** with their workload profile, expected frequency, and latency targets:

| ID | Business Question | Graph Translation | Workload | Frequency | Target Latency |
|---|---|---|---|---|---|
| **Q1** | Show a team's passing network in a match (positions & pass counts) | Retrieve `MatchPlayer` vertices + weighted `PASSED_TO_AGG` edges for `(matchId, teamId)` | Read-heavy | High (Dashboard) | < 50 ms |
| **Q2** | Who are the key playmakers of a team in a match? | Weighted in-degree, out-degree, and total degree on `PASSED_TO_AGG` | Read-heavy | High | < 50 ms |
| **Q3** | Who are the tactical bottlenecks / connectors? | Weighted **betweenness** and **closeness centrality** (`invWeight = 1/count`) via GDS | Read-heavy (Algo) | Medium | < 200 ms |
| **Q4** | Which pass sequences (2–5 passes) ended in a goal? | Variable-length directed path `(p1)-[:PASSED_TO*2..5]->(shooter)-[:TOOK_SHOT]->(Shot {isGoal:true})` within same possession | Read-heavy (Traversal) | Medium | < 300 ms |
| **Q5** | What are the most frequent 2-pass combinations leading to shots? | 3-node directed path pattern aggregated across matches by `(p1, p2, shooter)` | Read-heavy | Low–Medium | < 500 ms |
| **Q6** | How do two teams (or one team across matches) compare in style? | Subgraph **density** $D = |E|/(|V|(|V|-1))$ and **Freeman centralisation** $C_D$ on Starting XI | Read-heavy | Medium | < 150 ms |
| **Q7** | How did a substitution change the passing network? | Temporal slice of `PASSED_TO` before vs. after `Substitution.minute` | Read-heavy | Medium | < 150 ms |
| **Q8** | How did a red card affect the passing network? | Locate `Card {cardType IN ['Red Card','Second Yellow']}` and compare pre/post passing rate, density, and pass length | Read-heavy | Low | < 150 ms |
| **Q9** | Who are the most prolific passing duos across the tournament? | Cross-match traversal `(:Player)-[:APPEARED_AS]->(:MatchPlayer)-[:PASSED_TO_AGG]->(:MatchPlayer)<-[:APPEARED_AS]-(:Player)` | Read-heavy | Medium | < 200 ms |
| **Q10** | What happens if we press/mark out an opponent's key playmaker? | Bottleneck removal: share of team pass flow and shot-assists incident to vertex $v$ | Read-heavy | Medium | < 100 ms |
| **Q11** | Who are the best progressive & press-resistant passers? | Tournament-wide aggregation of `progressiveCount` and `underPressureCount` on `PASSED_TO_AGG` | Read-heavy | Medium | < 150 ms |
| **Q12** | Record a live completed pass during a match | Atomic write: `CREATE` raw `PASSED_TO` + `MERGE`/increment `PASSED_TO_AGG` | Write-heavy (Live) | 10–20 writes/min/match | < 20 ms |

---

## 3. Choice of Technology

Following Dan Sullivan (*NoSQL for Mere Mortals*, Chapter 15) and our course framework (`TP 6 — Choosing a Database`), we justify selecting a **Graph Database (Neo4j Community Edition)** over a relational database and the other three NoSQL families:

### Why a Graph Database Fits Football Passing Networks
1. **Index-Free Adjacency:** In Neo4j, each node stores direct pointers to its incident relationships. Traversing a 4-pass sequence `(p1)-[:PASSED_TO]->(p2)-[:PASSED_TO]->(p3)-[:PASSED_TO]->(p4)-[:TOOK_SHOT]->(s)` costs $O(d)$ per hop (local degree) regardless of total database size—avoiding repeated global table/index joins.
2. **Relationships as First-Class Citizens:** Passes are inherently directed, weighted, property-rich relationships between players. Many-to-many pass links require no artificial junction tables.
3. **Native Graph Algorithms & Declarative Pattern Matching:** Cypher expresses variable-length paths (`[:PASSED_TO*2..5]`) in one readable clause, while the **Neo4j Graph Data Science (GDS)** library natively computes weighted betweenness, closeness, PageRank, and community detection.

### Comparison with Relational and Other NoSQL Families

| Database Family | Strengths for This Domain | Weaknesses / Why Rejected |
|---|---|---|
| **Graph (Neo4j)** *(Selected)* | Native variable-length paths, index-free adjacency, declarative Cypher patterns, built-in GDS centrality algorithms. | Harder to shard horizontally across many servers (graph partitioning problem); high RAM usage if entire graph is cached. |
| **Relational (PostgreSQL)** | Strong ACID transactions, mature SQL aggregations (e.g., player totals, match summaries), strict schema. | Variable-length pass-to-goal chains require recursive CTEs (`WITH RECURSIVE`) with multiple self-joins on a `passes` table; no native betweenness centrality; query latency degrades sharply with hop depth. |
| **Document (MongoDB)** | Great for storing raw StatsBomb match JSON documents verbatim and flexible event schemas. | Cross-event graph traversals require expensive `$graphLookup` stages; poor fit for centrality and multi-hop tactical path queries. |
| **Column-Family (Cassandra)** | Massive write throughput for raw telemetry streams (millions of events/sec) partitioned by `(match_id, minute)`. | Query-first denormalization forbids ad-hoc traversals, joins, or variable-length path queries; no graph algorithms. |
| **Key-Value (Redis)** | Sub-millisecond lookups for live match scoreboards or cached player counters. | Values are opaque; cannot traverse multi-hop passing chains or compute network topology without exporting all data to application memory. |

---

## 4. Data Description and Quality Audit

### Source, Licence, and Subset Selection
- **Source:** [StatsBomb Open Data](https://github.com/statsbomb/open-data) (public GitHub repository, free for research and educational use under the StatsBomb Open Data User Agreement).
- **Selected Subset:** **FIFA World Cup 2022** (`competition_id = 43`, `season_id = 106`) — **64 matches** (32 national teams, 829 players).
- **Why This Subset:** The full StatsBomb repository spans dozens of competitions and gigabytes of JSON. FIFA World Cup 2022 is a complete, self-contained tournament of **191.83 MB** (234,637 raw JSON events) that downloads in **6.62 seconds**, transforms in **1.96 seconds**, and loads into Neo4j in under a minute on an 8 GB RAM laptop. It also features rich tactical contrasts (Spain's tiki-taka, Morocco's historic semi-final run, Argentina vs. France's 3-3 final with a pivotal 41st-minute double substitution, and 4 red/second-yellow cards).

### Dataset Summary After ETL (`scripts/etl_clean_transform.mjs`)
| Entity / Relationship | Count | CSV Size |
|---|---:|---:|
| `Team` nodes | 32 | 0.7 KB |
| `Player` nodes | 829 | 41.3 KB |
| `Match` nodes | 64 | 8.8 KB |
| `MatchPlayer` nodes | 1,998 | 240.2 KB |
| `Shot` nodes (regular + extra time) | 1,453 (169 goals) | 217.8 KB |
| `Substitution` nodes | 587 | 54.7 KB |
| `Card` nodes | 228 (224 Y, 3 2Y, 1 R) | 22.3 KB |
| `PASSED_TO` raw edges (Layer 2) | **56,346** | **9.40 MB** |
| `PASSED_TO_AGG` aggregated edges (Layer 1) | **15,206** | **1.02 MB** |

### Data-Quality Issues Discovered and How We Handled Them
1. **Incomplete / Unreceived Passes (12,169 of 68,515 = 17.8%):** StatsBomb records passes with `outcome` = `Incomplete`, `Out`, `Pass Offside`, `Unknown`, or `Injury Clearance` where no teammate completed reception. *Fix:* Filtered strictly to completed passes (`outcome == 'Complete'`) with a valid `recipient.id` and `passer != recipient`, yielding **56,346** clean passing edges.
2. **Null Player Nicknames (494 of 829 players = 59.6%):** `player_nickname` is `null` for nearly 60% of players in StatsBomb lineups. *Fix:* Coalesced `nickname = player_nickname ?? player_name` so every graph node displays a clean label.
3. **Penalty Shootout Events (`period == 5`):** 5 knockout matches went to penalty shootouts, producing **41** period-5 `Shot` events that are not part of open-play passing networks. *Fix:* Excluded `period == 5` shots from passing-network shot chains while preserving match outcomes.
4. **Split Card Storage (`Foul Committed` vs. `Bad Behaviour`):** A subtle StatsBomb schema quirk—**184 cards** appear nested inside `Foul Committed` events, while **44 cards (19.3%)** appear inside `Bad Behaviour` events (dissent, shirt removal—e.g. Vincent Aboubakar's second yellow against Brazil!). *Fix:* Unified extraction from both event types and recorded `sourceEventType` for auditability.
5. **Post-Match Shootout Red Card (Denzel Dumfries, 127'):** In Netherlands vs. Argentina, Dumfries received a second yellow during the penalty shootout (minute 127, after open play ended at 121'), producing 0 post-card passes. Our query cleanly flags this boundary case.

---

## 5. Data Model and Design Decisions

### Four-Step Course Design Method (`NoSQL_Lecture.pdf`, Slide 28)
1. **Queries:** Defined Q1–Q12 above.
2. **Entities (Vertices):** `Team`, `Player`, `Match`, `MatchPlayer`, `Shot`, `Substitution`, `Card`.
3. **Relations (Edges):** Directed edges chosen intentionally (`PASSED_TO` is asymmetric: A passing to B $\neq$ B passing to A).
4. **Translation:** Domain questions mapped to weighted degree, Brandes betweenness, harmonic closeness, subgraph density, Freeman centralisation, and bounded variable-length paths.

### Hybrid Two-Layer Property Graph Schema

```mermaid
graph LR
    P["Player<br/>(playerId, name, nickname)"] -->|APPEARED_AS| MP1["MatchPlayer<br/>(mpId, matchId, teamId,<br/>position, avgX, avgY, isStarter)"]
    MP1 -->|FOR_TEAM| T["Team<br/>(teamId, name)"]
    MP1 -->|IN_MATCH| M["Match<br/>(matchId, stage, date,<br/>homeScore, awayScore)"]
    T -->|PLAYED_IN<br/>side, score, formation| M

    MP1 -->|"PASSED_TO_AGG (Layer 1)<br/>count, avgLength, progressiveCount"| MP2["MatchPlayer"]
    MP1 -.->|"PASSED_TO (Layer 2)<br/>possession, seqOrder, minute, length"| MP2

    MP2 -->|TOOK_SHOT| S["Shot<br/>(shotId, xG, isGoal, minute)"]
    MP1 -->|SUBBED_OFF| SUB["Substitution<br/>(minute, reason)"]
    SUB -->|SUBBED_ON| MP2
    MP1 -->|RECEIVED_CARD| C["Card<br/>(cardType, minute)"]
```

### Key Design Decisions & Justifications
1. **Introducing the `MatchPlayer` Intermediate Node:** A player's average pitch coordinates `(avgX, avgY)`, tactical position, and passing links belong to a specific match. Scoping `PASSED_TO` and `PASSED_TO_AGG` to `MatchPlayer` isolates each match's subgraph, prevents cross-match path leakage during variable-length traversals, and allows GDS centrality projections without mixing matches—while `(:Player)-[:APPEARED_AS]->(:MatchPlayer)` still enables tournament-wide queries (Q9, Q11).
2. **Dual-Layer Passing Edges (`PASSED_TO_AGG` + `PASSED_TO`):**
   - **Layer 1 (`PASSED_TO_AGG` — 15,206 edges):** Pre-aggregated weighted edge per `(passer, receiver)` per match. Gives a **3.71× edge reduction** and **9.26× CSV size reduction**, making dashboard queries, centrality, density, and tournament duos dramatically faster.
   - **Layer 2 (`PASSED_TO` — 56,346 edges):** Preserves individual pass `minute`, `possession`, `seqOrder`, and coordinates—strictly required for chronological pass-to-goal sequences (Q4, Q5) and temporal slicing around substitutions/red cards (Q7, Q8).
3. **Strict Sequence Ordering (`possession` + `seqOrder`):** Adding a monotonically increasing `seqOrder` per possession prevents Cypher's variable-length path matcher `[:PASSED_TO*2..5]` from combining passes from different minutes or forming meaningless cycles.
4. **Constraints & Composite Indexes (`cypher/01_schema_constraints_indexes.cypher`):** Uniqueness constraints on all 7 node IDs plus composite range indexes on `MatchPlayer(matchId, teamId)` and `PASSED_TO(matchId, possession)` eliminate full label scans (`NodeByLabelScan` → `NodeIndexSeek`).

### Rejected Alternatives
| Alternative | Why It Was Rejected |
|---|---|
| **Direct `(:Player)-[:PASSED_TO {matchId}]->(:Player)` (no `MatchPlayer`)** | Mixes all 7 matches of a player onto one vertex; variable-length traversals risk leaking across matches unless every hop checks `matchId`; cannot store per-match `(avgX, avgY)` or `position` on the node. |
| **Raw `PASSED_TO` Edges Only (No Aggregation)** | Every centrality, density, or passing-network query must repeatedly scan and `count()` 56,346+ raw edges (or millions across multiple seasons), causing unnecessary CPU/DB-hit overhead. |
| **Aggregated `PASSED_TO_AGG` Edges Only (No Raw Events)** | Loses exact pass timestamps and possession order—making Q4 (pass-to-goal chains), Q7 (substitution before/after), and Q8 (red-card before/after) impossible to compute accurately. |
| **Undirected Passing Edges** | Passing is asymmetric: a goalkeeper passing to a striker is tactically different from a striker laying off to a midfielder. Directed edges preserve in-degree (receiving hub) vs. out-degree (distribution hub). |

---

## 6. Architecture and Implementation

### Environment & Reproducibility
- **Database:** Neo4j Community Edition `5.26.0` via Docker (`docker-compose.yml`), configured with **APOC** and **Graph Data Science (GDS)** plugins and capped at **1 GB heap + 512 MB page cache** for an 8 GB RAM laptop.
- **ETL & Analytics:** Node.js v24 (`scripts/download_statsbomb.mjs`, `scripts/etl_clean_transform.mjs`, `scripts/analyze_passing_networks.mjs`).
- **Neo4j Drivers & Scripts:** Native `LOAD CSV` (`cypher/02_load_csv.cypher`) + official Python `neo4j` driver batch loader (`scripts/ingest_neo4j.py`) and `PROFILE` benchmark suite (`scripts/benchmark_neo4j.py`).

### Repository Structure
```text
project34-football-passing-networks/
├── docker-compose.yml                  # Neo4j 5.26 Community + APOC + GDS (8 GB laptop safe)
├── requirements.txt                    # Python dependencies (neo4j, pandas, matplotlib, networkx)
├── cypher/
│   ├── 01_schema_constraints_indexes.cypher
│   ├── 02_load_csv.cypher              # Bulk LOAD CSV with IN TRANSACTIONS batching
│   └── 03_queries.cypher               # All 12 analytical & operational Cypher queries
├── scripts/
│   ├── download_statsbomb.mjs          # Downloads all 64 WC 2022 matches (191.83 MB)
│   ├── etl_clean_transform.mjs         # Data cleaning, DQ audit & CSV generation
│   ├── ingest_neo4j.py                 # Official Python driver batch ingestion
│   ├── benchmark_neo4j.py              # Neo4j PROFILE benchmark (Raw vs Agg, Index on/off)
│   └── analyze_passing_networks.mjs    # Full graph metrics, Brandes betweenness & SVG charts
├── data/processed/                     # 10 clean CSVs + data_quality_report.json
├── results/analytics_results.json      # Verified real outputs for all queries
├── charts/                             # Generated SVG pitch networks & style scatter plot
├── report/REPORT.md                    # Complete project report
└── presentation/SLIDES.md              # 5-minute oral presentation slides & Q&A prep
```

---

## 7. Real Analytical Results (FIFA World Cup 2022)

All results below were computed directly on the 64 cleaned StatsBomb FIFA World Cup 2022 matches (`results/analytics_results.json`).

### 7.1 Key Playmakers: Weighted Degree vs. Betweenness Centrality (Q1–Q3)

#### Case Study A: Argentina — FIFA World Cup Final (`Argentina 3-3 France`, matchId `3869685`)
Starter Network Topology: $|V| = 11$, $|E| = 82$, **Density $D = 0.7455$**, **Centralisation $C_D = 0.4060$**, Total Completed Passes = **560**.

| Player | Position | W-Out | W-In | Total W-Deg | Betweenness | Closeness | % Team Flow |
|---|---|---:|---:|---:|---:|---:|---:|
| **Enzo Fernandez** | Center Defensive Midfield | 79 | 84 | **163** | **0.3542** | 5.58 | 29.11% |
| **Nicolás Otamendi** | Left Center Back | 69 | 60 | **129** | **0.3625** | 6.21 | 23.04% |
| **Rodrigo De Paul** | Right Center Midfield | 57 | 66 | **123** | 0.1354 | 4.93 | 21.96% |
| **Lionel Messi** | Right Wing | 49 | 60 | **109** | 0.0771 | 4.25 | 19.46% |
| **Cristian Romero** | Right Center Back | 60 | 44 | **104** | 0.0250 | 5.35 | 18.57% |
| **Alexis MacAllister** | Left Center Midfield | 45 | 46 | **91** | 0.1229 | 4.55 | 16.25% |

> **Tactical Insight:** Enzo Fernandez (W-Deg 163, Betweenness 0.3542) and Otamendi (Betweenness 0.3625) acted as Argentina's structural bridges, whereas Lionel Messi had high weighted degree (109) but low betweenness (0.0771) because he operated as a final-third receiver/creator rather than a deep transit node.

![Argentina Passing Network — World Cup 2022 Final](../charts/pitch_argentina_final.svg)

#### Case Study B: Morocco vs. Spain — Round of 16 (`Morocco 0-0 Spain`, matchId `3869220`)
- **Morocco:** 250 completed passes, Starter Density **$D = 0.6636$**, Centralisation **$C_D = 0.5056$**, Progressive Pass Ratio **29.20%**.
- **Spain:** 960 completed passes, Starter Density **$D = 0.7818$**, Centralisation **$C_D = 0.6478$** (heavily centralized around **Rodri**: W-Deg **394**, Betweenness **0.5979**, **41.04%** of Spain's entire pass flow!).

| Morocco Player | Position | W-Out | W-In | Total W-Deg | Betweenness | % Team Flow |
|---|---|---:|---:|---:|---:|---:|
| **Azzedine Ounahi** | Right Center Midfield | 34 | 38 | **72** | **0.2347** | 28.80% |
| **Achraf Hakimi** | Right Back | 38 | 30 | **68** | 0.1833 | 27.20% |
| **Hakim Ziyech** | Right Wing | 26 | 32 | **58** | 0.0500 | 23.20% |
| **Sofyan Amrabat** | Center Defensive Midfield | 28 | 22 | **50** | **0.2014** | 20.00% |
| **Romain Saïss** | Left Center Back | 23 | 15 | **38** | 0.1708 | 15.20% |

> **Course Concept Illustration (Degree vs. Betweenness):** Notice Hakim Ziyech vs. Sofyan Amrabat! Ziyech had a higher weighted degree (58 vs. 50), yet Amrabat's **betweenness centrality was 4× higher (0.2014 vs. 0.0500)** because Amrabat served as the central bridge linking defense to midfield, while Ziyech operated on the right-wing perimeter.

![Morocco Passing Network — Round of 16 vs Spain](../charts/pitch_morocco_vs_spain.svg)

---

### 7.2 Pass Sequences Ending in Shots and Goals (Q4 & Q5)

#### Longest Goal-Scoring Pass Sequences (Variable-Length Paths)
| Rank | Match & Stage | Team | Min | Passes | Scorer | xG |
|---:|---|---|---:|---:|---|---:|
| 1 | England vs Iran (Group Stage) | England | 89' | **35** | Jack Grealish | 0.626 |
| 2 | South Korea vs Ghana (Group Stage) | Ghana | 33' | **31** | Mohammed Kudus | 0.201 |
| 3 | Poland vs Argentina (Group Stage) | Argentina | 66' | **27** | Julián Álvarez | 0.101 |
| 4 | Spain vs Costa Rica (Group Stage) | Spain | 20' | **26** | Marco Asensio | 0.092 |
| 5 | Spain vs Costa Rica (Group Stage) | Spain | 91' | **23** | Álvaro Morata | 0.164 |
| 6 | Netherlands vs USA (Round of 16) | Netherlands | 9' | **21** | Memphis Depay | 0.162 |
| 10 | **Morocco vs Portugal (Quarter-finals)** | **Morocco** | **41'** | **15** | **Youssef En-Nesyri** | **0.200** |

#### Most Frequent 2-Pass Combinations Leading to Shots (Q5)
| Team | Combination (`P1 → P2 → Shooter`) | Shots | Goals | Total xG |
|---|---|---:|---:|---:|
| **France** | Kylian Mbappé → Marcus Thuram → Kylian Mbappé | **3** | **2** | 0.178 |
| **United States** | Weston McKennie → Timothy Weah → Sergiño Dest | **3** | 0 | 0.146 |
| **Portugal** | Bernardo Silva → João Félix → Gonçalo Ramos | **2** | **1** | 0.539 |
| **France** | Dayot Upamecano → Kylian Mbappé → Olivier Giroud | **2** | **2** | 0.455 |
| **France** | Theo Hernández → Antoine Griezmann → Olivier Giroud | **2** | **1** | 0.326 |

---

### 7.3 Team Tactical Style Comparison & Cross-Match Evolution (Q6)

![Team Tactical Styles — Density vs Centralisation](../charts/team_style_density_vs_centralisation.svg)

#### Top vs. Contrast National Team Profiles (32 Teams)
| Team | Matches | Avg Starter Passes | Avg Density $D$ | Avg Centralisation $C_D$ | Progressive % | Tactical Archetype |
|---|---:|---:|---:|---:|---:|---|
| **Portugal** | 5 | 436.2 | **0.8164** | 0.4182 | 20.25% | Dense & Distributed |
| **England** | 5 | 481.0 | **0.8091** | 0.5176 | 20.59% | Structured Possession |
| **Croatia** | 7 | 480.6 | **0.8026** | 0.4825 | 21.48% | Midfield-Controlled |
| **Spain** | 4 | **709.5** | 0.7773 | **0.5716** | **16.03%** | Ultra-High Possession / Hub-Driven |
| **Morocco** | 7 | 276.0 | 0.7117 | 0.4833 | **25.45%** | Compact Counter-Attacking Block |
| **Iran** | 3 | 177.7 | **0.5849** | 0.4882 | **29.65%** | Ultra-Direct Vertical Play |

#### Same Team Across Matches: Morocco's 7-Match Tactical Evolution
| Date | Stage | Opponent | Score | Starter Passes | Density $D$ | Centralisation $C_D$ | Progressive % |
|---|---|---|---|---:|---:|---:|---:|
| 2022-11-23 | Group Stage | Croatia | 0-0 | 266 | 0.6636 | 0.4667 | 22.26% |
| 2022-11-27 | Group Stage | Belgium | 2-0 | 256 | 0.7455 | 0.3889 | 25.78% |
| 2022-12-01 | Group Stage | Canada | 2-1 | 293 | **0.7818** | 0.4896 | 24.84% |
| 2022-12-06 | Round of 16 | Spain | 0-0 (p) | 214 | 0.6636 | 0.5056 | 29.20% |
| 2022-12-10 | Quarter-finals | Portugal | 1-0 | **168** | **0.6455** | 0.4538 | **31.52%** |
| 2022-12-14 | Semi-finals | France | 0-2 | **444** | 0.7000 | 0.5380 | **21.55%** |
| 2022-12-17 | 3rd Place | Croatia | 1-2 | 291 | 0.7818 | 0.5404 | 22.97% |

> **Insight:** Against Spain and Portugal, Morocco executed a disciplined low block with minimal passing volume (214 and 168) and tournament-leading verticality (**29.2%–31.5% progressive passes**). When forced to chase France after conceding in the 5th minute, Morocco's passing volume **more than doubled to 444** while verticality fell to 21.55%.

---

### 7.4 Effect of a Substitution (Q7) & Red Cards (Q8)

#### Substitution Impact: France's 41st-Minute Double Sub in the World Cup Final
*(Giroud & Dembélé OFF → Marcus Thuram & Randal Kolo Muani ON)*

| Phase | Passes | Passes / Min | Unique Links | Density $D$ | Avg Pass Length | Progressive % |
|---|---:|---:|---:|---:|---:|---:|
| **Before Sub (0'–40')** | 116 | **2.90** | 57 | 0.5182 | 19.63 m | 19.83% |
| **After Sub (40'–120')** | 318 | **3.98 (+37.2%)** | 121 | **0.5762** | 20.30 m | **21.38%** |

#### Red Card Impact: All 4 Red / Second-Yellow Cards in FIFA World Cup 2022
| Match & Player | Card & Min | Phase | Passes | Passes / Min | Density $D$ | Avg Length |
|---|---|---|---:|---:|---:|---:|
| **Wales 0-2 Iran** (Wayne Hennessey) | Straight Red, 83' | Before / After | 415 → 23 | **5.00 → 1.35 (-73%)** | **0.571 → 0.200** | **20.6 → 28.5 m** |
| **Morocco 1-0 Portugal** (Walid Cheddira) | 2nd Yellow, 92' | Before / After | 180 → 4 | **1.96 → 0.80 (-59%)** | 0.539 → 0.150 | **21.0 → 54.8 m** |
| **Cameroon 1-0 Brazil** (Vincent Aboubakar) | 2nd Yellow, 92' | Before / After | 251 → 3 | **2.73 → 0.43 (-84%)** | 0.495 → 0.333 | **22.8 → 46.2 m** |
| **Netherlands 2-2 Argentina** (Denzel Dumfries) | 2nd Yellow, 127' | Before / After | 572 → 0 | 4.50 → 0.00 *(shootout)* | 0.600 → 0.000 | 21.2 → — |

> **Pattern:** Every in-play dismissal caused an immediate **59%–84% collapse in passing tempo**, a severe drop in network density, and a **38%–161% spike in average pass length** as the 10-man team abandoned short build-up in favor of long clearances.

---

## 8. Performance Evaluation & Scaling to Millions of Passes

### 8.1 Measured Design Comparison: Raw (`PASSED_TO`) vs. Aggregated (`PASSED_TO_AGG`)
We benchmarked Model A (raw event-level edges) against Model B (aggregated match-pair edges) and indexed vs. unindexed lookups over 50 runs on the full 64-match FIFA World Cup 2022 dataset (`scripts/analyze_passing_networks.mjs`), and provide `scripts/benchmark_neo4j.py` for live Neo4j `PROFILE` verification (DB hits & latency):

| Metric / Workload | Model A: Raw `PASSED_TO` | Model B: Aggregated `PASSED_TO_AGG` | Improvement |
|---|---:|---:|---:|
| Total Passing Edges | 56,346 | **15,206** | **3.71× fewer edges** |
| CSV Storage Footprint | 9.40 MB | **1.02 MB** | **9.26× smaller** |
| Q1 Match Passing Network (Scan) — Median | 5.568 ms | **0.319 ms** | **17.5× faster** |
| Q1 Match Passing Network (Indexed) — Median | — | **< 0.010 ms** (p95: 0.009 ms) | **> 500× faster** |
| Q2 Tournament Weighted Degree — Median | 7.701 ms | **0.837 ms** | **9.2× faster** |
| ETL Pipeline (234,637 JSON events → 10 CSVs) | — | **1.96 s** | ~119,700 events/s |

*(Note: When running against a live Neo4j 5.26 instance via `python scripts/benchmark_neo4j.py`, the same 3.71× edge reduction directly reduces Neo4j `Expand(All)` DB hits, while `mp_match_team_idx` converts `NodeByLabelScan` into `NodeIndexSeek`.)*

### 8.2 How to Aggregate Millions of Individual Passes into a Manageable Graph
Suppose a club's analytics platform ingests **10 seasons of the Top-5 European leagues** (~19,000 matches):
- **Raw passes:** $19,000 \times 880 \approx \mathbf{16.7\text{ million}}$ individual `PASSED_TO` edges (~3–5 GB in Neo4j store + indexes, causing heavy GC pressure on an 8 GB laptop).
- **Three-Tier Aggregation Strategy:**
  1. **Match-Level Aggregation (`PASSED_TO_AGG`):** Collapses ~880 passes/match into ~238 weighted edges/match (**3.71× reduction** → ~4.5M edges across 10 seasons). Keeps full match granularity.
  2. **15-Minute Time-Window Buckets (`PASSED_TO_WINDOW {bucket: 0..6}`):** When temporal slicing (substitutions/red cards) is needed without keeping 16.7M raw edges, bucketing into 15-minute windows reduces edge count by ~2–3× while preserving tactical phase shifts.
  3. **Season-Level Rollup (`PASSED_TO_SEASON`) + Cold Archive:** Materialize season-level edges between `(:Player)` nodes (~250K edges across 10 seasons — a **67× reduction**!), and retain raw `PASSED_TO` event edges only for the **current season (hot tier)** or for **shot-ending possessions** (only ~12% of all passes occur in possessions that end in a shot!), offloading older raw events to Parquet/object storage.

---

## 9. Scalability, Distribution, and Consistency

As covered in `NoSQL_Lecture.pdf` (Slide 38) and Lecture 3 (CAP Theorem):

1. **Why Graph Databases Scale Vertically First:** Unlike key-value or column-family stores where rows partition cleanly by hash key, **arbitrary graph partitioning is NP-hard (minimum-cut problem)**. Splitting a connected passing graph across servers causes multi-hop traversals (`[:PASSED_TO*2..5]`) to cross network boundaries ("network hop tax"), destroying index-free adjacency. Therefore, Neo4j primarily scales **vertically** (more RAM so the active working set fits in the page cache).
2. **Natural Domain Partitioning (Sharding) for Football:** Football data has an unusually clean natural cut: **pass edges never cross match or competition boundaries!** In Neo4j Enterprise **Fabric** (or application-level sharding), graphs can be partitioned cleanly by **Competition / Season** (e.g., Shard 1 = Premier League 2024–25, Shard 2 = World Cup 2022) with **zero cross-shard edges** for match-level queries (Q1–Q8, Q10). Only cross-competition player career queries (Q9, Q11) require a federated scatter-gather.
3. **Replication & Consistency (CAP Theorem):**
   - In a Neo4j **Autonomous / Causal Cluster**, primary servers use the **Raft consensus protocol** for writes, prioritizing **Consistency and Partition Tolerance (CP)** so concurrent live match updates (Q12) never corrupt `PASSED_TO_AGG` counters or create duplicate `MatchPlayer` nodes.
   - Read-heavy analytics dashboards (Q1–Q11) scale horizontally via **Read Replicas**, which replicate transaction logs asynchronously (**eventual consistency** with millisecond lag). Because post-match tactical analysis tolerates 1–2 seconds of replication lag, Neo4j's **Causal Bookmark** mechanism lets a user read their own writes while offloading 95%+ of analytical traffic to read replicas.

---

## 10. Limitations and Possible Improvements

- **Event Data vs. Optical Tracking:** StatsBomb Open Data captures *on-ball* events only. Off-ball runs, pressing traps, and defensive spacing require 25 Hz optical tracking data.
- **Static Full-Match Coordinates:** Storing one `(avgX, avgY)` per `MatchPlayer` averages out tactical formation changes (e.g., a winger switching flanks at half-time). *Improvement:* Compute per-half or per-15-minute coordinates.
- **Possession-Chain Cycles:** Long possession chains (like England's 35-pass goal) revisit the same players multiple times. While `seqOrder` handles this cleanly, deep variable-length Cypher patterns (`*1..35`) are expensive; modeling explicit `(:PassEvent)-[:NEXT_EVENT]->(:PassEvent)` chains makes arbitrary-length sequence traversal $O(L)$ linear time.
- **Future Enhancements:** Add **Expected Threat (xT)** edge weights to measure spatial value added per pass; add a FastAPI + Neovis.js interactive web UI for live coach exploration.

---

## 11. Conclusion

In this project, we designed, built, and evaluated a Neo4j graph database for **Football Passing Networks and Team Tactics Analysis** using the complete **FIFA World Cup 2022** StatsBomb Open Data corpus (64 matches, 234,637 events, 56,346 completed passes). Applying the course's query-driven design method led to a **Hybrid Dual-Layer Graph Model** (`MatchPlayer` + `PASSED_TO_AGG` + `PASSED_TO`) that balances fast network-wide centrality analytics (3.71× fewer edges, 9.2×–17.5× faster scans) with full chronological fidelity for pass-to-goal sequences and temporal substitution/red-card slicing. Our analysis uncovered authentic tactical patterns—from Azzedine Ounahi and Sofyan Amrabat's complementary centrality roles against Spain to France's +37.2% passing tempo surge after their 41st-minute Final double substitution and the 59%–84% passing collapse triggered by red cards.

---

## 12. Team Organisation and Schedule

| Member | Main Responsibilities |
|---|---|
| *Member 1* | Requirements analysis, StatsBomb data exploration, ETL & data-quality cleaning scripts |
| *Member 2* | Neo4j graph modeling, constraints/indexes, Docker setup, `LOAD CSV` & Python ingestion |
| *Member 3* | Cypher query suite (Q1–Q12), GDS centrality & variable-length path queries, visualizations |
| *Member 4* | Performance evaluation (Raw vs. Aggregated, Index study), CAP/distribution analysis, report & slides |

*(Schedule followed the 5-week course roadmap: Week 1 Requirements & Setup → Week 2 Data Model & ETL → Week 3 Queries → Week 4 Benchmarks & Distribution → Week 5 Report & Presentation.)*

---

## 13. References and Appendices

### References
1. Sullivan, D. (2015). *NoSQL for Mere Mortals*. Addison-Wesley Professional (Chapters 13–15: Graph Databases & Choosing a Database).
2. Meier, A., & Kaufmann, M. (2019). *SQL & NoSQL Databases: Models, Languages, Consistency Options and Architectures for Big Data Management*. Springer Vieweg.
3. Knari, A. (2026). *NoSQL Module Lectures & Practical Sessions (TP 5: Graph Databases with Neo4j; TP 6: Choosing a Database)*. UIR — ESIN.
4. StatsBomb Open Data. `https://github.com/statsbomb/open-data` (FIFA World Cup 2022, Competition 43, Season 106).
5. Neo4j Documentation (v5.26) & Neo4j Graph Data Science (GDS) Library Manual. `https://neo4j.com/docs/`.
6. **AI Tools Disclosure:** An AI coding assistant (Antigravity / Gemini) was used to assist with scaffolding the ETL pipeline, Cypher query syntax verification, SVG chart generation, and report structuring. All dataset metrics, architectural decisions, and course mappings were verified against the raw StatsBomb JSON files and UIR lecture materials.

### Appendix A: Installation and Reproduction Instructions
```bash
# 1. Download all 64 FIFA World Cup 2022 matches from StatsBomb Open Data (~192 MB)
node scripts/download_statsbomb.mjs

# 2. Clean, audit data quality, and generate Neo4j-ready CSVs in data/processed/
node scripts/etl_clean_transform.mjs

# 3. Start Neo4j 5.26 Community Edition (with APOC & GDS, 1 GB heap cap)
docker compose up -d

# 4. Ingest data into Neo4j via Python official driver (or cypher/02_load_csv.cypher)
pip install -r requirements.txt
python scripts/ingest_neo4j.py --uri bolt://localhost:7687 --user neo4j --password football2022

# 5. Run Neo4j PROFILE benchmarks (Raw vs Aggregated & With vs Without Indexes)
python scripts/benchmark_neo4j.py

# 6. Run local graph analytics & regenerate SVG charts
node scripts/analyze_passing_networks.mjs
```
