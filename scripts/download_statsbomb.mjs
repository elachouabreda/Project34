#!/usr/bin/env node
/**
 * Download StatsBomb Open Data for FIFA World Cup 2022
 * Competition ID: 43 (FIFA World Cup), Season ID: 106 (2022)
 * Source: https://github.com/statsbomb/open-data (CC-BY / StatsBomb Open Data License)
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAW_DIR = path.resolve(__dirname, '../data/raw');
const EVENTS_DIR = path.join(RAW_DIR, 'events');
const LINEUPS_DIR = path.join(RAW_DIR, 'lineups');

const BASE_URL = 'https://raw.githubusercontent.com/statsbomb/open-data/master/data';
const COMP_ID = 43;
const SEASON_ID = 106;
const CONCURRENCY = 8;

async function fetchJson(url, destPath) {
  try {
    const stat = await fs.stat(destPath);
    if (stat.size > 0) return { cached: true, bytes: stat.size };
  } catch {
    // file does not exist yet
  }
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  await fs.writeFile(destPath, buf);
  return { cached: false, bytes: buf.length };
}

async function runPool(items, worker, concurrency) {
  const results = [];
  let idx = 0;
  async function next() {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await worker(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, next));
  return results;
}

async function main() {
  const t0 = Date.now();
  await fs.mkdir(EVENTS_DIR, { recursive: true });
  await fs.mkdir(LINEUPS_DIR, { recursive: true });

  console.log('1. Downloading competitions.json and FIFA World Cup 2022 matches (43/106)...');
  await fetchJson(`${BASE_URL}/competitions.json`, path.join(RAW_DIR, 'competitions.json'));
  const matchesPath = path.join(RAW_DIR, `matches_${COMP_ID}_${SEASON_ID}.json`);
  await fetchJson(`${BASE_URL}/matches/${COMP_ID}/${SEASON_ID}.json`, matchesPath);

  const matches = JSON.parse(await fs.readFile(matchesPath, 'utf8'));
  console.log(`   Found ${matches.length} matches in FIFA World Cup 2022.`);

  let totalBytes = 0;
  let downloaded = 0;
  let cached = 0;

  console.log(`2. Downloading events and lineups for ${matches.length} matches (concurrency=${CONCURRENCY})...`);
  await runPool(
    matches,
    async (m) => {
      const id = m.match_id;
      const ev = await fetchJson(`${BASE_URL}/events/${id}.json`, path.join(EVENTS_DIR, `${id}.json`));
      const lu = await fetchJson(`${BASE_URL}/lineups/${id}.json`, path.join(LINEUPS_DIR, `${id}.json`));
      totalBytes += ev.bytes + lu.bytes;
      if (ev.cached && lu.cached) cached++;
      else downloaded++;
    },
    CONCURRENCY
  );

  const sec = ((Date.now() - t0) / 1000).toFixed(2);
  console.log(`Done in ${sec}s. Matches downloaded: ${downloaded}, cached: ${cached}, total raw size: ${(totalBytes / (1024 * 1024)).toFixed(2)} MB.`);
}

main().catch((err) => {
  console.error('Download failed:', err);
  process.exit(1);
});
