# Project 34 — Football Passing Networks and Team Tactics Analysis

**NoSQL Databases Semester Project (Graph Database — Neo4j Community Edition / Cypher)**  
Dataset: **StatsBomb Open Data — FIFA World Cup 2022** (64 matches, 234,637 raw events, 56,346 completed passes)

## Quick Start & Reproducibility

### 1. Download & Transform Data (already included in `data/processed/`)
```bash
python scripts/download_statsbomb.py      # Downloads all 64 WC 2022 matches (~192 MB)
python scripts/etl_clean_transform.py     # Audits data quality & generates 10 Neo4j CSVs
```

### 2. Start Neo4j Community Edition (Docker, 8 GB laptop safe)
```bash
docker compose up -d
# Neo4j Browser: http://localhost:7474  (neo4j / football2022)
```

### 3. Load Schema & Data into Neo4j
**Option A — Official Python Driver:**
```bash
pip install -r requirements.txt
python scripts/ingest_neo4j.py --uri bolt://localhost:7687 --user neo4j --password football2022
```
**Option B — Native Neo4j `LOAD CSV` (via `cypher-shell` or Neo4j Browser):**
1. Run `cypher/01_schema_constraints_indexes.cypher`
2. Run `cypher/02_load_csv.cypher`

### 4. Run Queries & Benchmarks
- All 12 Cypher queries (with GDS centrality, variable-length goal chains, substitution & red-card slicing): `cypher/03_queries.cypher`
- Neo4j `PROFILE` benchmark (Raw vs. Aggregated & With vs. Without Indexes): `python scripts/benchmark_neo4j.py`
- Local graph analytics & SVG chart generator: `python scripts/analyze_passing_networks.py`

## Deliverables
- **Full Written Report:** `report/REPORT.md`
- **5-Minute Presentation Slides & Q&A Prep:** `presentation/SLIDES.md`
- **Generated Visuals:** `charts/pitch_argentina_final.svg`, `charts/pitch_morocco_vs_spain.svg`, `charts/team_style_density_vs_centralisation.svg`
- **Verified Analytics Output:** `results/analytics_results.json` & `data/processed/data_quality_report.json`
