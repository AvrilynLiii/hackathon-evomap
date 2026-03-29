#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CAPSULES_PATH = path.join(__dirname, '..', 'assets', 'gep', 'capsules.json');
const GENES_PATH = path.join(__dirname, '..', 'assets', 'gep', 'genes.json');

// Top 5 GStack genes for the capsule
const TOP_GENES = [
  'gstack-office-hours-v1',
  'gstack-investigate-v1',
  'gstack-qa-v1',
  'gstack-review-v1',
  'gstack-cso-v1',
];

function main() {
  // Read existing capsules
  let existing = { version: 1, capsules: [] };
  if (fs.existsSync(CAPSULES_PATH)) {
    try {
      existing = JSON.parse(fs.readFileSync(CAPSULES_PATH, 'utf8'));
    } catch (e) {}
  }

  // Read genes to get signals
  const genes = JSON.parse(fs.readFileSync(GENES_PATH, 'utf8'));
  const geneMap = {};
  genes.genes.forEach(g => { geneMap[g.id] = g; });

  // Collect all signals from top genes
  const allSignals = [];
  TOP_GENES.forEach(id => {
    if (geneMap[id] && geneMap[id].signals_match) {
      allSignals.push(...geneMap[id].signals_match);
    }
  });

  // Build capsule content for hashing
  const capsuleContent = TOP_GENES.map(id => geneMap[id]?.dna || '').join('\n');
  const contentHash = crypto.createHash('sha256').update(capsuleContent).digest('hex');

  const capsule = {
    type: 'Capsule',
    schema_version: '1.5.0',
    id: 'capsule_gstack_dev_toolkit_v1',
    trigger: [...new Set(allSignals)],
    gene: TOP_GENES[0], // Primary gene
    gene_bundle: TOP_GENES,
    summary: 'GStack Developer Toolkit: 5 core AI agent skills distilled from GStack (YC-caliber pitch evaluation, systematic debugging, QA testing, code review, security audit). Designed for software development agents. Skills evolve through EvoMap natural selection.',
    confidence: 0.8,
    blast_radius: {
      files: 0,
      lines: 0,
    },
    outcome: {
      status: 'compiled',
      score: 0.8,
    },
    success_streak: 0,
    env_fingerprint: {
      node_version: process.version,
      platform: process.platform,
      arch: process.arch,
      os_release: require('os').release(),
      evolver_version: '1.40.0',
      cwd: '.',
      captured_at: new Date().toISOString(),
    },
    env_requirements: {
      requires: ['llm_system_prompt', 'multi_turn_conversation'],
      benefits_from: ['code_execution', 'file_read', 'web_search'],
      domain: 'software_development',
    },
    a2a: {
      eligible_to_broadcast: true,
    },
    asset_id: `sha256:${contentHash}`,
  };

  // Keep existing non-gstack capsules, replace gstack ones
  const otherCapsules = existing.capsules.filter(c => !c.id.startsWith('capsule_gstack'));

  const output = {
    version: 1,
    capsules: [...otherCapsules, capsule],
  };

  fs.writeFileSync(CAPSULES_PATH, JSON.stringify(output, null, 2) + '\n', 'utf8');
  console.log(`Capsule written: ${capsule.id}`);
  console.log(`  Genes: ${TOP_GENES.join(', ')}`);
  console.log(`  Signals: ${capsule.trigger.length} triggers`);
  console.log(`  Hash: ${capsule.asset_id}`);
}

main();
