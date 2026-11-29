#!/usr/bin/env node
/**
 * Project 34: Football Passing Networks and Team Tactics Analysis
 * Real Graph Analytics, Centrality (Brandes Betweenness, Weighted Degree, Closeness),
 * Pass-to-Shot/Goal Variable-Length Chains, Substitution & Red-Card Impact,
 * Local Model A vs Model B Benchmarks, and SVG Pitch/Chart Generation.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROC_DIR = path.resolve(__dirname, '../data/processed');
const RES_DIR = path.resolve(__dirname, '../results');
const CHART_DIR = path.resolve(__dirname, '../charts');

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQ = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

async function loadCsv(name) {
  const txt = await fs.readFile(path.join(PROC_DIR, name), 'utf8');
  const lines = txt.trim().split(/\r?\n/);
  const headers = parseCsvLine(lines[0]);
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const vals = parseCsvLine(lines[i]);
    const obj = {};
    for (let j = 0; j < headers.length; j++) obj[headers[j]] = vals[j] ?? '';
    rows.push(obj);
  }
  return rows;
}

/**
 * Weighted Brandes Betweenness Centrality on a directed weighted graph
 * Edge distance = 1 / weight (higher pass volume = shorter tactical distance)
 */
function computeCentralities(nodes, edges) {
  const adj = new Map();
  const inDeg = new Map();
  const outDeg = new Map();
  const wInDeg = new Map();
  const wOutDeg = new Map();
  for (const v of nodes) {
    adj.set(v, []);
    inDeg.set(v, 0);
    outDeg.set(v, 0);
    wInDeg.set(v, 0);
    wOutDeg.set(v, 0);
  }
  for (const e of edges) {
    if (!adj.has(e.from) || !adj.has(e.to)) continue;
    adj.get(e.from).push({ to: e.to, weight: e.weight, dist: 1.0 / e.weight });
    outDeg.set(e.from, outDeg.get(e.from) + 1);
    inDeg.set(e.to, inDeg.get(e.to) + 1);
    wOutDeg.set(e.from, wOutDeg.get(e.from) + e.weight);
    wInDeg.set(e.to, wInDeg.get(e.to) + e.weight);
  }

  const CB = new Map(nodes.map((v) => [v, 0.0]));
  const closeness = new Map(nodes.map((v) => [v, 0.0]));
  const eps = 1e-9;

  for (const s of nodes) {
    const S = [];
    const P = new Map(nodes.map((v) => [v, []]));
    const sigma = new Map(nodes.map((v) => [v, 0]));
    const dist = new Map(nodes.map((v) => [v, Infinity]));
    sigma.set(s, 1);
    dist.set(s, 0);

    // Simple priority queue via array (|V| <= 16 per team per match, so O(V^2) is < 0.05ms)
    const visited = new Set();
    while (visited.size < nodes.length) {
      let u = null;
      let best = Infinity;
      for (const v of nodes) {
        if (!visited.has(v) && dist.get(v) < best) {
          best = dist.get(v);
          u = v;
        }
      }
      if (u === null || best === Infinity) break;
      visited.add(u);
      S.push(u);
      for (const { to: w, dist: d } of adj.get(u)) {
        const alt = dist.get(u) + d;
        if (alt < dist.get(w) - eps) {
          dist.set(w, alt);
          sigma.set(w, sigma.get(u));
          P.set(w, [u]);
        } else if (Math.abs(alt - dist.get(w)) <= eps) {
          sigma.set(w, sigma.get(w) + sigma.get(u));
          P.get(w).push(u);
        }
      }
    }

    // Harmonic closeness for directed graphs
    let harm = 0;
    for (const v of nodes) {
      if (v !== s && dist.get(v) < Infinity && dist.get(v) > 0) {
        harm += 1.0 / dist.get(v);
      }
    }
    closeness.set(s, nodes.length > 1 ? harm / (nodes.length - 1) : 0);

    // Accumulation
    const delta = new Map(nodes.map((v) => [v, 0.0]));
    while (S.length > 0) {
      const w = S.pop();
      for (const v of P.get(w)) {
        const c = (sigma.get(v) / sigma.get(w)) * (1.0 + delta.get(w));
        delta.set(v, delta.get(v) + c);
      }
      if (w !== s) {
        CB.set(w, CB.get(w) + delta.get(w));
      }
    }
  }

  // Normalize betweenness by (V-1)(V-2) for directed graphs
  const norm = nodes.length > 2 ? (nodes.length - 1) * (nodes.length - 2) : 1;
  const metrics = new Map();
  for (const v of nodes) {
    metrics.set(v, {
      inDeg: inDeg.get(v),
      outDeg: outDeg.get(v),
      wInDeg: wInDeg.get(v),
      wOutDeg: wOutDeg.get(v),
      wTotalDeg: wInDeg.get(v) + wOutDeg.get(v),
      betweenness: Number((CB.get(v) / norm).toFixed(4)),
      closeness: Number(closeness.get(v).toFixed(4)),
    });
  }
  return metrics;
}

function teamTopology(starters, edges) {
  const set = new Set(starters);
  const subEdges = edges.filter((e) => set.has(e.from) && set.has(e.to));
  const V = starters.length;
  const E = subEdges.length;
  const density = V > 1 ? E / (V * (V - 1)) : 0;

  const wDeg = new Map(starters.map((v) => [v, 0]));
  let totalPasses = 0;
  for (const e of subEdges) {
    wDeg.set(e.from, wDeg.get(e.from) + e.weight);
    totalPasses += e.weight;
  }
  const vals = Array.from(wDeg.values());
  const maxVal = Math.max(...vals, 0);
  const sumDiff = vals.reduce((acc, x) => acc + (maxVal - x), 0);
  const centralisation = maxVal > 0 && V > 1 ? sumDiff / ((V - 1) * maxVal) : 0;

  return {
    V,
    E,
    totalPasses,
    density: Number(density.toFixed(4)),
    centralisation: Number(centralisation.toFixed(4)),
  };
}

function renderPitchNetworkSvg(title, subtitle, nodes, edges, outPath) {
  const W = 900, H = 620;
  const padL = 55, padT = 85, pitchW = 790, pitchH = 490;
  const sx = (x) => padL + (x / 120) * pitchW;
  const sy = (y) => padT + (y / 80) * pitchH;

  const maxEdge = Math.max(...edges.map((e) => e.weight), 1);
  const maxDeg = Math.max(...nodes.map((n) => n.wTotalDeg), 1);

  const nodeById = new Map(nodes.map((n) => [n.mpId, n]));
  const edgeEls = edges
    .filter((e) => e.weight >= 3 && nodeById.has(e.from) && nodeById.has(e.to))
    .map((e) => {
      const a = nodeById.get(e.from);
      const b = nodeById.get(e.to);
      const sw = 1.2 + (e.weight / maxEdge) * 7.5;
      const op = 0.25 + (e.weight / maxEdge) * 0.65;
      return `<line x1="${sx(a.avgX).toFixed(1)}" y1="${sy(a.avgY).toFixed(1)}" x2="${sx(b.avgX).toFixed(1)}" y2="${sy(b.avgY).toFixed(1)}" stroke="#f59e0b" stroke-width="${sw.toFixed(2)}" stroke-opacity="${op.toFixed(2)}" stroke-linecap="round"/>`;
    })
    .join('\n  ');

  const nodeEls = nodes
    .map((n) => {
      const r = 10 + (n.wTotalDeg / maxDeg) * 16;
      const cx = sx(n.avgX).toFixed(1);
      const cy = sy(n.avgY).toFixed(1);
      const fill = n.betweenness >= 0.15 ? '#ef4444' : '#38bdf8';
      const shortName = n.playerName.split(' ').slice(-1)[0];
      return `<g>
    <circle cx="${cx}" cy="${cy}" r="${r.toFixed(1)}" fill="${fill}" fill-opacity="0.92" stroke="#0f172a" stroke-width="2"/>
    <text x="${cx}" y="${(Number(cy) + 4).toFixed(1)}" text-anchor="middle" fill="#0f172a" font-size="10" font-weight="700">${n.wTotalDeg}</text>
    <text x="${cx}" y="${(Number(cy) - r - 5).toFixed(1)}" text-anchor="middle" fill="#f8fafc" font-size="11.5" font-weight="600">${shortName}</text>
  </g>`;
    })
    .join('\n  ');

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="font-family: 'Segoe UI', Arial, sans-serif; background:#0f172a;">
  <text x="${W / 2}" y="34" text-anchor="middle" fill="#f8fafc" font-size="20" font-weight="700">${title}</text>
  <text x="${W / 2}" y="58" text-anchor="middle" fill="#94a3b8" font-size="13">${subtitle}</text>
  <!-- Pitch -->
  <rect x="${padL}" y="${padT}" width="${pitchW}" height="${pitchH}" rx="6" fill="#14532d" stroke="#86efac" stroke-width="2"/>
  <line x1="${padL + pitchW / 2}" y1="${padT}" x2="${padL + pitchW / 2}" y2="${padT + pitchH}" stroke="#86efac" stroke-width="1.5" stroke-opacity="0.6"/>
  <circle cx="${padL + pitchW / 2}" cy="${padT + pitchH / 2}" r="56" fill="none" stroke="#86efac" stroke-width="1.5" stroke-opacity="0.6"/>
  <rect x="${padL}" y="${padT + pitchH * 0.22}" width="${pitchW * 0.15}" height="${pitchH * 0.56}" fill="none" stroke="#86efac" stroke-width="1.5" stroke-opacity="0.6"/>
  <rect x="${padL + pitchW * 0.85}" y="${padT + pitchH * 0.22}" width="${pitchW * 0.15}" height="${pitchH * 0.56}" fill="none" stroke="#86efac" stroke-width="1.5" stroke-opacity="0.6"/>
  <text x="${padL + pitchW - 8}" y="${padT + pitchH + 22}" text-anchor="end" fill="#94a3b8" font-size="11">Attacking direction →   |   Node size = Weighted Degree   |   Red = High Betweenness (≥ 0.15)   |   Edges ≥ 3 passes</text>
  ${edgeEls}
  ${nodeEls}
</svg>`;
  return fs.writeFile(outPath, svg, 'utf8');
}

function renderTeamStyleScatterSvg(teamStats, outPath) {
  const W = 880, H = 560;
  const padL = 75, padR = 45, padT = 75, padB = 70;
  const pw = W - padL - padR, ph = H - padT - padB;

  const xs = teamStats.map((t) => t.avgDensity);
  const ys = teamStats.map((t) => t.avgCentralisation);
  const minX = Math.min(...xs) - 0.03, maxX = Math.max(...xs) + 0.03;
  const minY = Math.min(...ys) - 0.03, maxY = Math.max(...ys) + 0.03;

  const sx = (x) => padL + ((x - minX) / (maxX - minX)) * pw;
  const sy = (y) => padT + ph - ((y - minY) / (maxY - minY)) * ph;

  const highlight = new Set(['Spain', 'Argentina', 'France', 'Morocco', 'Croatia', 'Brazil', 'England', 'Portugal', 'Germany', 'Japan', 'Netherlands']);
  const dots = teamStats
    .map((t) => {
      const cx = sx(t.avgDensity).toFixed(1);
      const cy = sy(t.avgCentralisation).toFixed(1);
      const isHi = highlight.has(t.team);
      const col = t.team === 'Morocco' ? '#ef4444' : t.team === 'Argentina' ? '#38bdf8' : t.team === 'Spain' ? '#f59e0b' : isHi ? '#a78bfa' : '#64748b';
      const r = isHi ? 7.5 : 5;
      const lbl = isHi
        ? `<text x="${(Number(cx) + 9).toFixed(1)}" y="${(Number(cy) + 4).toFixed(1)}" fill="#f8fafc" font-size="11.5" font-weight="600">${t.team}</text>`
        : '';
      return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${col}" fill-opacity="0.9" stroke="#0f172a" stroke-width="1.5"/>${lbl}`;
    })
    .join('\n  ');

  const avgX = xs.reduce((a, b) => a + b, 0) / xs.length;
  const avgY = ys.reduce((a, b) => a + b, 0) / ys.length;

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="font-family: 'Segoe UI', Arial, sans-serif; background:#0f172a;">
  <text x="${W / 2}" y="34" text-anchor="middle" fill="#f8fafc" font-size="19" font-weight="700">FIFA World Cup 2022: Team Tactical Styles (Passing Density vs. Centralisation)</text>
  <text x="${W / 2}" y="56" text-anchor="middle" fill="#94a3b8" font-size="12.5">All 32 national teams — computed on Starting XI aggregated passing subgraphs (StatsBomb Open Data)</text>
  <rect x="${padL}" y="${padT}" width="${pw}" height="${ph}" fill="#1e293b" stroke="#334155" stroke-width="1.5"/>
  <line x1="${sx(avgX).toFixed(1)}" y1="${padT}" x2="${sx(avgX).toFixed(1)}" y2="${padT + ph}" stroke="#475569" stroke-dasharray="5,5"/>
  <line x1="${padL}" y1="${sy(avgY).toFixed(1)}" x2="${padL + pw}" y2="${sy(avgY).toFixed(1)}" stroke="#475569" stroke-dasharray="5,5"/>
  <text x="${padL + pw - 8}" y="${padT + 20}" text-anchor="end" fill="#94a3b8" font-size="11">Dense &amp; Hub-Driven</text>
  <text x="${padL + pw - 8}" y="${padT + ph - 10}" text-anchor="end" fill="#94a3b8" font-size="11">Dense &amp; Distributed (Tiki-Taka)</text>
  <text x="${padL + 10}" y="${padT + 20}" fill="#94a3b8" font-size="11">Direct &amp; Star-Reliant</text>
  <text x="${padL + 10}" y="${padT + ph - 10}" fill="#94a3b8" font-size="11">Compact &amp; Balanced</text>
  <text x="${W / 2}" y="${H - 22}" text-anchor="middle" fill="#cbd5e1" font-size="13" font-weight="600">Average Network Density D = |E| / (|V|(|V|-1))  [mean = ${avgX.toFixed(3)}]</text>
  <text x="24" y="${H / 2}" text-anchor="middle" fill="#cbd5e1" font-size="13" font-weight="600" transform="rotate(-90 24 ${H / 2})">Freeman Degree Centralisation C_D  [mean = ${avgY.toFixed(3)}]</text>
  ${dots}
</svg>`;
  return fs.writeFile(outPath, svg, 'utf8');
}

async function main() {
  await fs.mkdir(RES_DIR, { recursive: true });
  await fs.mkdir(CHART_DIR, { recursive: true });

  const [matches, mps, passesRaw, passesAgg, shots, subs, cards] = await Promise.all([
    loadCsv('matches.csv'),
    loadCsv('match_players.csv'),
    loadCsv('passes_raw.csv'),
    loadCsv('passes_agg.csv'),
    loadCsv('shots.csv'),
    loadCsv('substitutions.csv'),
    loadCsv('cards.csv'),
  ]);

  const matchById = new Map(matches.map((m) => [Number(m.matchId), m]));
  const mpById = new Map(mps.map((mp) => [mp.mpId, mp]));

  // Group agg edges by (matchId, teamId)
  const aggByMT = new Map();
  for (const r of passesAgg) {
    const key = `${r.matchId}_${r.teamId}`;
    if (!aggByMT.has(key)) aggByMT.set(key, []);
    aggByMT.get(key).push({
      from: r.fromMpId,
      to: r.toMpId,
      weight: Number(r.count),
      progressive: Number(r.progressiveCount),
      underPressure: Number(r.underPressureCount),
      shotAssists: Number(r.shotAssistCount),
      goalAssists: Number(r.goalAssistCount),
      avgLength: Number(r.avgLength),
    });
  }

  // Group MatchPlayers by (matchId, teamId)
  const mpByMT = new Map();
  for (const mp of mps) {
    const key = `${mp.matchId}_${mp.teamId}`;
    if (!mpByMT.has(key)) mpByMT.set(key, []);
    mpByMT.get(key).push(mp);
  }

  // -------------------------------------------------------------------------
  // 1. Key Match Passing Networks & Playmaker Centrality
  // -------------------------------------------------------------------------
  const findMatch = (h, a, stageSub) =>
    matches.find(
      (m) =>
        ((m.homeTeamName === h && m.awayTeamName === a) ||
          (m.homeTeamName === a && m.awayTeamName === h)) &&
        (!stageSub || m.stage.includes(stageSub))
    );

  const finalMatch = findMatch('Argentina', 'France', 'Final');
  const morEspMatch = findMatch('Morocco', 'Spain', 'Round of 16');
  const morPorMatch = findMatch('Morocco', 'Portugal', 'Quarter');

  function analyzeTeamMatch(matchObj, teamName) {
    const mid = Number(matchObj.matchId);
    const tid =
      matchObj.homeTeamName === teamName ? Number(matchObj.homeTeamId) : Number(matchObj.awayTeamId);
    const key = `${mid}_${tid}`;
    const teamMps = mpByMT.get(key) ?? [];
    const edges = aggByMT.get(key) ?? [];
    const starters = teamMps.filter((p) => p.isStarter === 'true').map((p) => p.mpId);
    const allIds = teamMps.map((p) => p.mpId);

    const cent = computeCentralities(allIds, edges);
    const topo = teamTopology(starters, edges);
    const starterSet = new Set(starters);
    const totalTeamPasses = edges.reduce((s, e) => s + e.weight, 0);

    const playersRanked = teamMps
      .map((p) => {
        const c = cent.get(p.mpId);
        return {
          mpId: p.mpId,
          playerName: p.playerName,
          position: p.position,
          isStarter: p.isStarter === 'true',
          avgX: Number(p.avgX || 60),
          avgY: Number(p.avgY || 40),
          ...c,
          pctTeamFlow: Number(((c.wTotalDeg / Math.max(totalTeamPasses, 1)) * 100).toFixed(2)),
        };
      })
      .sort((a, b) => b.wTotalDeg - a.wTotalDeg);

    return {
      matchId: mid,
      stage: matchObj.stage,
      scoreline: `${matchObj.homeTeamName} ${matchObj.homeScore}-${matchObj.awayScore} ${matchObj.awayTeamName}`,
      team: teamName,
      totalPasses: totalTeamPasses,
      starterTopology: topo,
      topPlaymakers: playersRanked.slice(0, 11),
      starterNodes: playersRanked.filter((p) => starterSet.has(p.mpId)),
      edges,
    };
  }

  const argFinal = analyzeTeamMatch(finalMatch, 'Argentina');
  const fraFinal = analyzeTeamMatch(finalMatch, 'France');
  const morEsp = analyzeTeamMatch(morEspMatch, 'Morocco');
  const espMor = analyzeTeamMatch(morEspMatch, 'Spain');
  const morPor = analyzeTeamMatch(morPorMatch, 'Morocco');

  // Render SVG pitch passing networks
  await renderPitchNetworkSvg(
    `Argentina Passing Network — World Cup 2022 Final (${argFinal.scoreline})`,
    `Starters Density D = ${argFinal.starterTopology.density} | Centralisation C_D = ${argFinal.starterTopology.centralisation} | Total Passes = ${argFinal.totalPasses}`,
    argFinal.starterNodes,
    argFinal.edges,
    path.join(CHART_DIR, 'pitch_argentina_final.svg')
  );
  await renderPitchNetworkSvg(
    `Morocco Passing Network — Round of 16 (${morEsp.scoreline})`,
    `Starters Density D = ${morEsp.starterTopology.density} | Centralisation C_D = ${morEsp.starterTopology.centralisation} | Total Passes = ${morEsp.totalPasses}`,
    morEsp.starterNodes,
    morEsp.edges,
    path.join(CHART_DIR, 'pitch_morocco_vs_spain.svg')
  );

  // -------------------------------------------------------------------------
  // 2. All 32 Teams Style Comparison + Morocco's 7-Match Evolution
  // -------------------------------------------------------------------------
  const perTeamMatches = new Map();
  for (const m of matches) {
    for (const [tid, tname] of [
      [Number(m.homeTeamId), m.homeTeamName],
      [Number(m.awayTeamId), m.awayTeamName],
    ]) {
      const key = `${m.matchId}_${tid}`;
      const teamMps = mpByMT.get(key) ?? [];
      const starters = teamMps.filter((p) => p.isStarter === 'true').map((p) => p.mpId);
      const edges = aggByMT.get(key) ?? [];
      const topo = teamTopology(starters, edges);
      const totalPasses = edges.reduce((s, e) => s + e.weight, 0);
      const progPasses = edges.reduce((s, e) => s + e.progressive, 0);
      const rec = {
        matchId: Number(m.matchId),
        date: m.matchDate,
        stage: m.stage,
        opponent: tname === m.homeTeamName ? m.awayTeamName : m.homeTeamName,
        scoreline: `${m.homeTeamName} ${m.homeScore}-${m.awayScore} ${m.awayTeamName}`,
        totalPasses,
        progressivePct: Number(((progPasses / Math.max(totalPasses, 1)) * 100).toFixed(2)),
        ...topo,
      };
      if (!perTeamMatches.has(tname)) perTeamMatches.set(tname, []);
      perTeamMatches.get(tname).push(rec);
    }
  }

  const teamStyleSummary = Array.from(perTeamMatches.entries())
    .map(([team, arr]) => ({
      team,
      matches: arr.length,
      avgPasses: Number((arr.reduce((s, x) => s + x.totalPasses, 0) / arr.length).toFixed(1)),
      avgDensity: Number((arr.reduce((s, x) => s + x.density, 0) / arr.length).toFixed(4)),
      avgCentralisation: Number(
        (arr.reduce((s, x) => s + x.centralisation, 0) / arr.length).toFixed(4)
      ),
      avgProgressivePct: Number(
        (arr.reduce((s, x) => s + x.progressivePct, 0) / arr.length).toFixed(2)
      ),
    }))
    .sort((a, b) => b.avgDensity - a.avgDensity);

  await renderTeamStyleScatterSvg(
    teamStyleSummary,
    path.join(CHART_DIR, 'team_style_density_vs_centralisation.svg')
  );

  const moroccoEvolution = (perTeamMatches.get('Morocco') ?? []).sort((a, b) =>
    a.date.localeCompare(b.date)
  );

  // -------------------------------------------------------------------------
  // 3. Variable-Length Pass Sequences Ending in Shots / Goals
  // -------------------------------------------------------------------------
  const passesByMatchPoss = new Map();
  for (const p of passesRaw) {
    const key = `${p.matchId}_${p.possession}`;
    if (!passesByMatchPoss.has(key)) passesByMatchPoss.set(key, []);
    passesByMatchPoss.get(key).push(p);
  }
  for (const arr of passesByMatchPoss.values()) {
    arr.sort((a, b) => Number(a.seqOrder) - Number(b.seqOrder));
  }

  const goalChains = [];
  const combo3Map = new Map();

  for (const s of shots) {
    const key = `${s.matchId}_${s.possession}`;
    const pList = passesByMatchPoss.get(key) ?? [];
    const sOrder = Number(s.seqOrder);
    // Walk backwards continuously from the shooter while teamId matches and receiver == previous passer
    const chain = [];
    let curTarget = s.shooterMpId;
    let expectedOrder = sOrder - 1;

    for (let i = pList.length - 1; i >= 0; i--) {
      const p = pList[i];
      if (Number(p.seqOrder) > expectedOrder) continue;
      if (p.teamId !== s.teamId) break;
      if (p.toMpId === curTarget && Number(p.seqOrder) === expectedOrder) {
        chain.unshift(p);
        curTarget = p.fromMpId;
        expectedOrder--;
      } else {
        break;
      }
    }

    if (chain.length >= 2) {
      // Record last 2-pass combo (3 players: A -> B -> Shooter)
      const last2 = chain.slice(-2);
      const p1 = mpById.get(last2[0].fromMpId)?.playerName ?? '?';
      const p2 = mpById.get(last2[1].fromMpId)?.playerName ?? '?';
      const p3 = mpById.get(s.shooterMpId)?.playerName ?? '?';
      const team = mpById.get(s.shooterMpId)?.teamName ?? '?';
      const cKey = `${team} | ${p1} → ${p2} → ${p3}`;
      let c = combo3Map.get(cKey);
      if (!c) c = { team, combo: `${p1} → ${p2} → ${p3}`, shots: 0, goals: 0, totalXg: 0 };
      c.shots += 1;
      if (s.isGoal === 'true') c.goals += 1;
      c.totalXg += Number(s.statsbombXg);
      combo3Map.set(cKey, c);
    }

    if (s.isGoal === 'true' && chain.length >= 2) {
      const m = matchById.get(Number(s.matchId));
      const names = [
        ...chain.map((e) => mpById.get(e.fromMpId)?.playerName ?? '?'),
        mpById.get(s.shooterMpId)?.playerName ?? '?',
      ];
      goalChains.push({
        matchId: Number(s.matchId),
        stage: m.stage,
        match: `${m.homeTeamName} vs ${m.awayTeamName}`,
        team: mpById.get(s.shooterMpId)?.teamName ?? '?',
        minute: Number(s.minute),
        passCount: chain.length,
        sequence: names.join(' → '),
        xG: Number(s.statsbombXg),
      });
    }
  }

  goalChains.sort((a, b) => b.passCount - a.passCount || b.xG - a.xG);
  const topShotCombos = Array.from(combo3Map.values())
    .map((c) => ({ ...c, totalXg: Number(c.totalXg.toFixed(3)) }))
    .sort((a, b) => b.shots - a.shots || b.totalXg - a.totalXg)
    .slice(0, 15);

  // -------------------------------------------------------------------------
  // 4. Top Tournament Passing Duos (Cross-Match)
  // -------------------------------------------------------------------------
  const duoMap = new Map();
  for (const r of passesAgg) {
    const a = mpById.get(r.fromMpId);
    const b = mpById.get(r.toMpId);
    if (!a || !b) continue;
    const [id1, id2] =
      Number(a.playerId) < Number(b.playerId)
        ? [a.playerId, b.playerId]
        : [b.playerId, a.playerId];
    const [n1, n2] =
      Number(a.playerId) < Number(b.playerId)
        ? [a.playerName, b.playerName]
        : [b.playerName, a.playerName];
    const key = `${a.teamName}_${id1}_${id2}`;
    let d = duoMap.get(key);
    if (!d) d = { team: a.teamName, playerA: n1, playerB: n2, totalPasses: 0, matches: new Set() };
    d.totalPasses += Number(r.count);
    d.matches.add(r.matchId);
    duoMap.set(key, d);
  }
  const topDuos = Array.from(duoMap.values())
    .map((d) => ({ team: d.team, playerA: d.playerA, playerB: d.playerB, matches: d.matches.size, totalPasses: d.totalPasses }))
    .sort((a, b) => b.totalPasses - a.totalPasses)
    .slice(0, 15);

  // -------------------------------------------------------------------------
  // 5. Effect of a Substitution (France 41st min double sub in WC Final)
  // -------------------------------------------------------------------------
  function slicePasses(matchId, teamId, splitMinute, endMinute = 120) {
    const teamPasses = passesRaw.filter(
      (p) => Number(p.matchId) === matchId && Number(p.teamId) === teamId
    );
    const summarize = (arr, durationMins) => {
      const links = new Set(arr.map((p) => `${p.fromMpId}_${p.toMpId}`));
      const nodes = new Set([...arr.map((p) => p.fromMpId), ...arr.map((p) => p.toMpId)]);
      const avgLen = arr.reduce((s, p) => s + Number(p.length), 0) / Math.max(arr.length, 1);
      const prog = arr.filter((p) => p.isProgressive === 'true').length;
      const press = arr.filter((p) => p.underPressure === 'true').length;
      const d = nodes.size > 1 ? links.size / (nodes.size * (nodes.size - 1)) : 0;
      return {
        passes: arr.length,
        passesPerMin: Number((arr.length / Math.max(durationMins, 1)).toFixed(2)),
        activeNodes: nodes.size,
        uniqueLinks: links.size,
        density: Number(d.toFixed(4)),
        avgPassLength: Number(avgLen.toFixed(2)),
        progressivePct: Number(((prog / Math.max(arr.length, 1)) * 100).toFixed(2)),
        underPressurePct: Number(((press / Math.max(arr.length, 1)) * 100).toFixed(2)),
      };
    };
    const before = teamPasses.filter((p) => Number(p.minute) < splitMinute);
    const after = teamPasses.filter((p) => Number(p.minute) >= splitMinute);
    return {
      before: summarize(before, splitMinute),
      after: summarize(after, Math.max(endMinute - splitMinute, 1)),
    };
  }

  const fraTeamId = Number(
    finalMatch.homeTeamName === 'France' ? finalMatch.homeTeamId : finalMatch.awayTeamId
  );
  const fraFinalSubImpact = {
    match: `${finalMatch.homeTeamName} vs ${finalMatch.awayTeamName} (${finalMatch.stage})`,
    team: 'France',
    event: '41st-min double tactical substitution (Giroud & Dembélé OFF → Thuram & Kolo Muani ON)',
    splitMinute: 40,
    ...slicePasses(Number(finalMatch.matchId), fraTeamId, 40, 120),
  };

  // Also check Argentina's Di Maria sub at 63'
  const argTeamId = Number(
    finalMatch.homeTeamName === 'Argentina' ? finalMatch.homeTeamId : finalMatch.awayTeamId
  );
  const argFinalSubImpact = {
    match: `${finalMatch.homeTeamName} vs ${finalMatch.awayTeamName} (${finalMatch.stage})`,
    team: 'Argentina',
    event: '64th-min substitution (Di María OFF → Marcos Acuña ON)',
    splitMinute: 63,
    ...slicePasses(Number(finalMatch.matchId), argTeamId, 63, 120),
  };

  // -------------------------------------------------------------------------
  // 6. Effect of Red Cards (All 4 Red / Second-Yellow Cards in WC 2022)
  // -------------------------------------------------------------------------
  const redCardEvents = cards.filter(
    (c) => c.cardType === 'Red Card' || c.cardType === 'Second Yellow'
  );
  const redCardAnalysis = redCardEvents.map((c) => {
    const m = matchById.get(Number(c.matchId));
    const mp = mpById.get(c.mpId);
    const cardMin = Number(c.minute);
    const maxMin = Math.max(
      ...passesRaw.filter((p) => Number(p.matchId) === Number(c.matchId)).map((p) => Number(p.minute)),
      95
    );
    return {
      matchId: Number(c.matchId),
      match: `${m.homeTeamName} ${m.homeScore}-${m.awayScore} ${m.awayTeamName}`,
      stage: m.stage,
      team: mp?.teamName ?? '?',
      player: mp?.playerName ?? '?',
      cardType: c.cardType,
      minute: cardMin,
      matchEndMinute: maxMin,
      ...slicePasses(Number(c.matchId), Number(c.teamId), cardMin, maxMin),
    };
  });

  // -------------------------------------------------------------------------
  // 7. Local Performance & Design Comparison (Model A Raw vs Model B Aggregated)
  // -------------------------------------------------------------------------
  const RUNS = 50;
  function bench(fn) {
    const times = [];
    let out;
    for (let i = 0; i < RUNS; i++) {
      const t0 = performance.now();
      out = fn();
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    return {
      medianMs: Number(times[Math.floor(RUNS / 2)].toFixed(3)),
      p95Ms: Number(times[Math.floor(RUNS * 0.95)].toFixed(3)),
      resultSize: out,
    };
  }

  // Full scan on raw edges vs full scan on agg edges vs indexed (Map) lookup on agg edges
  const rawMatchEdgesBench = bench(() => {
    const map = new Map();
    for (const r of passesRaw) {
      if (r.matchId === String(finalMatch.matchId) && r.teamId === String(argTeamId)) {
        const k = `${r.fromMpId}_${r.toMpId}`;
        map.set(k, (map.get(k) ?? 0) + 1);
      }
    }
    return map.size;
  });

  const aggScanBench = bench(() => {
    let n = 0;
    for (const r of passesAgg) {
      if (r.matchId === String(finalMatch.matchId) && r.teamId === String(argTeamId)) n++;
    }
    return n;
  });

  const aggIndexedBench = bench(() => {
    const list = aggByMT.get(`${finalMatch.matchId}_${argTeamId}`) ?? [];
    return list.length;
  });

  const tournamentDegRawBench = bench(() => {
    const deg = new Map();
    for (const r of passesRaw) {
      deg.set(r.fromMpId, (deg.get(r.fromMpId) ?? 0) + 1);
    }
    return deg.size;
  });

  const tournamentDegAggBench = bench(() => {
    const deg = new Map();
    for (const r of passesAgg) {
      deg.set(r.fromMpId, (deg.get(r.fromMpId) ?? 0) + Number(r.count));
    }
    return deg.size;
  });

  const results = {
    keyMatches: {
      argentinaFinal: { ...argFinal, starterNodes: undefined, edges: undefined },
      franceFinal: { ...fraFinal, starterNodes: undefined, edges: undefined },
      moroccoVsSpain: { ...morEsp, starterNodes: undefined, edges: undefined },
      spainVsMorocco: { ...espMor, starterNodes: undefined, edges: undefined },
      moroccoVsPortugal: { ...morPor, starterNodes: undefined, edges: undefined },
    },
    teamStyleTop10: teamStyleSummary.slice(0, 10),
    teamStyleBottom5: teamStyleSummary.slice(-5),
    teamStyleAll: teamStyleSummary,
    moroccoEvolution,
    longestGoalChains: goalChains.slice(0, 15),
    topShotCombos,
    topPassingDuos: topDuos,
    substitutionImpact: [fraFinalSubImpact, argFinalSubImpact],
    redCardAnalysis,
    localBenchmark: {
      rawEdgesCount: passesRaw.length,
      aggEdgesCount: passesAgg.length,
      edgeReductionFactor: Number((passesRaw.length / passesAgg.length).toFixed(2)),
      matchNetworkRawScan: rawMatchEdgesBench,
      matchNetworkAggScan: aggScanBench,
      matchNetworkAggIndexed: aggIndexedBench,
      tournamentDegreeRaw: tournamentDegRawBench,
      tournamentDegreeAgg: tournamentDegAggBench,
    },
  };

  await fs.writeFile(
    path.join(RES_DIR, 'analytics_results.json'),
    JSON.stringify(results, null, 2),
    'utf8'
  );

  console.log('=== ANALYTICS & CHARTS COMPLETE ===');
  console.log('Argentina Final top 5 playmakers:', argFinal.topPlaymakers.slice(0, 5).map((p) => `${p.playerName} (wDeg=${p.wTotalDeg}, betw=${p.betweenness})`));
  console.log('Morocco vs Spain top 5 playmakers:', morEsp.topPlaymakers.slice(0, 5).map((p) => `${p.playerName} (wDeg=${p.wTotalDeg}, betw=${p.betweenness})`));
  console.log('Longest goal chain:', goalChains[0]);
  console.log('Top 3 passing duos:', topDuos.slice(0, 3));
  console.log('Red cards analyzed:', redCardAnalysis.length);
  console.log('Local benchmark:', JSON.stringify(results.localBenchmark));
}

main().catch((err) => {
  console.error('Analysis failed:', err);
  process.exit(1);
});
