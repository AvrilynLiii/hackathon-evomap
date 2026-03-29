#!/usr/bin/env node
'use strict';

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { publishSkillToHub } = require('../src/gep/skillPublisher');
const { loadGenes } = require('../src/gep/assetStore');
const fs = require('fs');
const path = require('path');

const STATE_FILE = path.join(__dirname, '..', '.publish-state.json');

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch (e) {}
  return { published: [], failed: [] };
}

function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
}

function randomDelay(minSec, maxSec) {
  const ms = (minSec + Math.random() * (maxSec - minSec)) * 1000;
  return new Promise(r => setTimeout(r, ms));
}

async function main() {
  const state = loadState();
  const published = new Set(state.published);
  const genes = loadGenes();
  const gstackGenes = genes.filter(g => g.id.startsWith('gstack-') && !published.has(g.id));

  if (gstackGenes.length === 0) {
    console.log('All GStack genes already published! Total: ' + state.published.length);
    return;
  }

  console.log(`[${new Date().toISOString()}] ${gstackGenes.length} genes remaining to publish (${published.size} already done)\n`);

  let attempt = 0;
  const MAX_ATTEMPTS = 5;

  while (gstackGenes.length > 0 && attempt < MAX_ATTEMPTS) {
    attempt++;
    console.log(`\n=== Attempt ${attempt}/${MAX_ATTEMPTS} — ${gstackGenes.length} genes remaining ===\n`);

    const batch = [...gstackGenes];
    const stillFailed = [];

    for (const gene of batch) {
      const result = await publishSkillToHub(gene, { tags: gene.signals_match });

      if (result.ok) {
        console.log(`  [OK]   ${gene.id}`);
        published.add(gene.id);
        state.published.push(gene.id);
        saveState(state);
        // Remove from retry list
        const idx = gstackGenes.indexOf(gene);
        if (idx !== -1) gstackGenes.splice(idx, 1);
      } else if (result.error === 'publish_rate_exceeded') {
        console.log(`  [RATE] ${gene.id} — will retry`);
        stillFailed.push(gene.id);
        // Wait longer after rate limit hit
        console.log(`  ... waiting 30-60s before next attempt ...`);
        await randomDelay(30, 60);
      } else {
        console.log(`  [FAIL] ${gene.id} — ${result.error}`);
        stillFailed.push(gene.id);
      }

      // Random delay between 8-15 seconds
      await randomDelay(8, 15);
    }

    if (gstackGenes.length > 0) {
      const waitMin = 3 + attempt * 2; // 5, 7, 9, 11, 13 minutes
      console.log(`\n${gstackGenes.length} still rate-limited. Waiting ${waitMin} minutes before retry...\n`);
      await new Promise(r => setTimeout(r, waitMin * 60 * 1000));
    }
  }

  console.log(`\n=== FINAL STATUS ===`);
  console.log(`Published: ${published.size}`);
  console.log(`Remaining: ${gstackGenes.length}`);

  if (gstackGenes.length > 0) {
    console.log(`\nStill failed (re-run this script later):`);
    gstackGenes.forEach(g => console.log(`  - ${g.id}`));
  } else {
    console.log(`\nAll GStack genes published successfully!`);
  }

  saveState(state);
}

main().catch(e => { console.error(e); process.exit(1); });
