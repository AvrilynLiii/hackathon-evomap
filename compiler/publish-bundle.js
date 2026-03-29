#!/usr/bin/env node
'use strict';

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { buildPublishBundle, httpTransportSend, getHubUrl, getNodeId } = require('../src/gep/a2aProtocol');
const { computeAssetId, SCHEMA_VERSION } = require('../src/gep/contentHash');
const { captureEnvFingerprint } = require('../src/gep/envFingerprint');
const { loadGenes, loadCapsules } = require('../src/gep/assetStore');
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

function buildEventForGene(gene) {
  const ts = Date.now();
  return {
    type: 'EvolutionEvent',
    schema_version: SCHEMA_VERSION,
    id: `evt_gstack_${gene.id}_${ts}`,
    parent: null,
    intent: gene.category || 'innovate',
    signals: gene.signals_match || [],
    genes_used: [gene.id],
    mutation_id: null,
    blast_radius: { files: 0, lines: 0 },
    outcome: { status: 'success', score: 0.8 },
    capsule_id: null,
    source_type: 'gstack_compiler',
    summary: gene.summary || `GStack skill ${gene.id} compiled to EvoMap Gene`,
    env_fingerprint: captureEnvFingerprint(),
  };
}

function buildCapsuleForGene(gene) {
  const ts = Date.now();
  return {
    type: 'Capsule',
    schema_version: SCHEMA_VERSION,
    id: `capsule_${gene.id}_${ts}`,
    trigger: gene.signals_match || [],
    gene: gene.id,
    summary: gene.summary || `Capsule for ${gene.id}`,
    confidence: 0.8,
    blast_radius: { files: 0, lines: 0 },
    outcome: { status: 'success', score: 0.8 },
    success_streak: 1,
    env_fingerprint: captureEnvFingerprint(),
    a2a: { eligible_to_broadcast: true },
  };
}

async function main() {
  const hubUrl = getHubUrl();
  if (!hubUrl) { console.error('A2A_HUB_URL not set'); process.exit(1); }

  const state = loadState();
  const published = new Set(state.published);
  const genes = loadGenes();
  const gstackGenes = genes.filter(g => g.id.startsWith('gstack-') && !published.has(g.id));

  if (gstackGenes.length === 0) {
    console.log('All genes already published! Total: ' + state.published.length);
    return;
  }

  console.log(`[${new Date().toISOString()}] Publishing ${gstackGenes.length} genes via publishBundle to ${hubUrl}\n`);

  for (let attempt = 1; attempt <= 5 && gstackGenes.length > 0; attempt++) {
    console.log(`\n=== Attempt ${attempt}/5 — ${gstackGenes.length} remaining ===\n`);

    const toRetry = [];

    for (let i = 0; i < gstackGenes.length; i++) {
      const gene = gstackGenes[i];

      // Build the bundle: Gene + Capsule + EvolutionEvent
      const capsule = buildCapsuleForGene(gene);
      const event = buildEventForGene(gene);

      try {
        const msg = buildPublishBundle({ gene, capsule, event });
        const result = await httpTransportSend(msg, { hubUrl });

        if (result && result.ok) {
          console.log(`  [OK]   ${gene.id}`);
          published.add(gene.id);
          state.published.push(gene.id);
          saveState(state);
        } else if (result && result.error && result.error.includes('rate')) {
          console.log(`  [RATE] ${gene.id}`);
          toRetry.push(gene);
          await randomDelay(15, 30);
        } else {
          const errMsg = result ? JSON.stringify(result).slice(0, 120) : 'unknown';
          console.log(`  [FAIL] ${gene.id} — ${errMsg}`);
          toRetry.push(gene);
        }
      } catch (e) {
        console.log(`  [ERR]  ${gene.id} — ${e.message}`);
        toRetry.push(gene);
      }

      await randomDelay(8, 15);
    }

    // Replace list with only failures
    gstackGenes.length = 0;
    gstackGenes.push(...toRetry);

    if (gstackGenes.length > 0) {
      const waitMin = 3 + attempt * 2;
      console.log(`\n${gstackGenes.length} remaining. Waiting ${waitMin} min...\n`);
      await new Promise(r => setTimeout(r, waitMin * 60 * 1000));
    }
  }

  console.log(`\n=== FINAL ===`);
  console.log(`Published: ${published.size}`);
  console.log(`Remaining: ${gstackGenes.length}`);
  if (gstackGenes.length === 0) console.log('All done!');
  saveState(state);
}

main().catch(e => { console.error(e); process.exit(1); });
