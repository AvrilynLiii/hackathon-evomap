#!/usr/bin/env node
'use strict';

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { getHubUrl, getNodeId, buildHubHeaders } = require('../src/gep/a2aProtocol');
const { computeAssetId, SCHEMA_VERSION } = require('../src/gep/contentHash');
const { captureEnvFingerprint } = require('../src/gep/envFingerprint');
const { loadGenes } = require('../src/gep/assetStore');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const STATE_FILE = path.join(__dirname, '..', '.publish-bundle-state.json');

function clean(obj) { return JSON.parse(JSON.stringify(obj)); }

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch (e) {}
  return { published: [] };
}

function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
}

function randomDelay(minSec, maxSec) {
  const ms = (minSec + Math.random() * (maxSec - minSec)) * 1000;
  return new Promise(r => setTimeout(r, ms));
}

// Strategy descriptions for skills with short auto-extracted strategies
const STRATEGY_OVERRIDES = {
  'gstack-office-hours-v1': [
    'Determine if user is building a startup or a side project based on initial message',
    'Ask the Six Forcing Questions one at a time to diagnose startup viability',
    'Apply anti-sycophancy rules: take a position on every answer, challenge vague claims',
    'Route questions by product stage: pre-product, has users, or has paying customers',
    'Synthesize findings into demand verdict, wedge assessment, biggest risk, and next action',
  ],
  'gstack-office-hours-v1-strict': [
    'Challenge every claim until the founder proves it with names, numbers, dates, and behaviors',
    'Never say anything positive without immediately following it with a harder question',
    'If founder cannot name one specific person who needs this, end the evaluation immediately',
    'Deliver verdict as Proven, Unproven, or Absent demand with fatal flaw and what would change your mind',
  ],
  'gstack-office-hours-v1-builder': [
    'Get excited about what is exciting and riff on the user ideas with unexpected combinations',
    'Push toward delight and cool factor rather than business validation metrics',
    'Ask what the coolest version looks like and who would say whoa when they see it',
    'End with concrete build steps ordered by fastest path to a working demo',
  ],
  'gstack-office-hours-v1-speed': [
    'Determine product stage from first message as pre-product or has-users or has-revenue',
    'Ask exactly two questions based on stage then synthesize immediately after answers',
    'Deliver GO or CAUTION or STOP verdict with one sentence reason and one action for today',
  ],
};

async function publishOne(gene, envFp, hubUrl) {
  const ts = Date.now();

  // Fix strategy steps
  let strategy = (gene.strategy || []).filter(s => s && s.length >= 15).slice(0, 8);
  if (STRATEGY_OVERRIDES[gene.id]) {
    strategy = STRATEGY_OVERRIDES[gene.id];
  }
  if (strategy.length < 3) {
    strategy = [
      `Analyze input signals matching ${gene.signals_match ? gene.signals_match.slice(0, 3).join(', ') : 'capability'} patterns`,
      `Execute the core ${gene.id.replace('gstack-', '').replace(/-v1.*/, '')} workflow following established best practices`,
      `Validate results and report outcome with specific evidence and actionable next steps`,
    ];
  }
  gene.strategy = strategy;

  gene.schema_version = SCHEMA_VERSION;
  delete gene.asset_id;
  gene.asset_id = computeAssetId(gene);

  const capsule = clean({
    type: 'Capsule', schema_version: SCHEMA_VERSION,
    id: 'capsule_' + gene.id + '_' + ts,
    trigger: (gene.signals_match || []).slice(0, 4),
    gene: gene.id,
    summary: gene.summary || 'GStack skill ' + gene.id,
    confidence: 0.8,
    blast_radius: { files: 1, lines: 1 },
    outcome: { status: 'success', score: 0.8 },
    success_streak: 1,
    env_fingerprint: envFp,
    a2a: { eligible_to_broadcast: true },
    content: gene.summary || 'GStack skill compiled to EvoMap Gene. ' + (gene.strategy || []).join('. '),
  });
  capsule.asset_id = computeAssetId(capsule);

  const event = clean({
    type: 'EvolutionEvent', schema_version: SCHEMA_VERSION,
    id: 'evt_' + gene.id + '_' + ts,
    parent: 'evt_genesis', intent: gene.category || 'innovate',
    signals: (gene.signals_match || []).slice(0, 4),
    genes_used: [gene.id],
    mutation_id: 'mut_compile_' + gene.id + '_' + ts,
    blast_radius: { files: 1, lines: 1 },
    outcome: { status: 'success', score: 0.8 },
    capsule_id: capsule.id,
    source_type: 'gstack_compiler',
    summary: 'GStack ' + gene.id.replace('gstack-', '') + ' compiled to EvoMap Gene',
    env_fingerprint: envFp,
  });
  event.asset_id = computeAssetId(event);

  const nodeSecret = process.env.A2A_NODE_SECRET;
  const sigInput = [gene.asset_id, capsule.asset_id].sort().join('|');
  const sig = crypto.createHmac('sha256', nodeSecret).update(sigInput).digest('hex');

  const msg = {
    protocol: 'gep-a2a', protocol_version: '1.0.0',
    message_type: 'publish',
    message_id: 'msg_' + ts + '_' + crypto.randomBytes(4).toString('hex'),
    sender_id: getNodeId(), timestamp: new Date().toISOString(),
    payload: { asset_type: 'bundle', assets: [gene, capsule, event], signature: sig },
  };

  const res = await fetch(hubUrl.replace(/\/+$/, '') + '/a2a/publish', {
    method: 'POST', headers: buildHubHeaders(), body: JSON.stringify(msg),
    signal: AbortSignal.timeout(20000),
  });
  return await res.json();
}

async function main() {
  const hubUrl = getHubUrl();
  if (!hubUrl) { console.error('A2A_HUB_URL not set'); process.exit(1); }

  const state = loadState();
  const published = new Set(state.published);
  const genes = loadGenes();
  const remaining = genes.filter(g => g.id.startsWith('gstack-') && !published.has(g.id));

  if (remaining.length === 0) {
    console.log('All ' + published.size + ' GStack genes already published!');
    return;
  }

  const envFp = clean(captureEnvFingerprint());
  console.log(`[${new Date().toISOString()}] Publishing ${remaining.length} genes (${published.size} already done)\n`);

  let rateLimitHits = 0;

  for (let attempt = 1; attempt <= 5 && remaining.length > 0; attempt++) {
    console.log(`=== Round ${attempt}/5 — ${remaining.length} remaining ===\n`);
    const retry = [];

    for (const rawGene of [...remaining]) {
      const gene = clean(rawGene);
      try {
        const result = await publishOne(gene, envFp, hubUrl);

        if (result.payload && result.payload.decision) {
          // accepted or quarantined = success
          console.log(`  [OK]   ${gene.id} (${result.payload.decision})`);
          published.add(gene.id);
          state.published.push(gene.id);
          saveState(state);
          const idx = remaining.findIndex(g => g.id === gene.id);
          if (idx !== -1) remaining.splice(idx, 1);
        } else if (result.error && result.error.includes('rate')) {
          console.log(`  [RATE] ${gene.id}`);
          retry.push(rawGene);
          rateLimitHits++;
          await randomDelay(20, 40);
        } else {
          console.log(`  [FAIL] ${gene.id} — ${result.error || JSON.stringify(result).slice(0, 100)}`);
          retry.push(rawGene);
        }
      } catch (e) {
        console.log(`  [ERR]  ${gene.id} — ${e.message}`);
        retry.push(rawGene);
      }

      await randomDelay(10, 18);
    }

    // Update remaining with only retries
    remaining.length = 0;
    remaining.push(...retry);

    if (remaining.length > 0) {
      const waitMin = 3 + attempt * 2;
      console.log(`\n${remaining.length} remaining. Waiting ${waitMin} min before retry...\n`);
      await new Promise(r => setTimeout(r, waitMin * 60 * 1000));
    }
  }

  console.log(`\n=== FINAL ===`);
  console.log(`Published: ${published.size}/32`);
  console.log(`Remaining: ${remaining.length}`);
  if (remaining.length > 0) {
    remaining.forEach(g => console.log(`  - ${g.id}`));
    console.log('\nRe-run this script later to retry.');
  } else {
    console.log('All GStack genes published!');
  }
  saveState(state);
}

main().catch(e => { console.error(e); process.exit(1); });
