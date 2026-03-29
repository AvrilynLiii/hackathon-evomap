#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

// --- Config ---
const GSTACK_DIR = path.join(require('os').homedir(), '.claude', 'skills', 'gstack');
const GENES_OUTPUT = path.join(__dirname, '..', 'assets', 'gep', 'genes.json');
const HAND_CRAFTED_DIR = path.join(__dirname, '..', 'genes');

// Tool name mapping: Claude Code tools -> generic verbs
const TOOL_MAP = {
  'AskUserQuestion': 'ask the user',
  'Read': 'read the content',
  'Write': 'write the output',
  'Edit': 'modify the content',
  'Bash': 'execute the command',
  'Agent': 'delegate to a sub-task',
  'Grep': 'search for',
  'Glob': 'search for files',
  'WebSearch': 'look up',
  'WebFetch': 'fetch from the web',
  'TaskCreate': 'create a task',
  'TaskUpdate': 'update the task',
  'EnterPlanMode': 'start planning',
  'ExitPlanMode': 'finish planning',
  'NotebookEdit': 'edit the notebook',
};

// Skill category -> mutation weights
const CATEGORY_WEIGHTS = {
  debug:    { innovate: 0.2, optimize: 0.3, repair: 0.5 },
  creative: { innovate: 0.5, optimize: 0.3, repair: 0.2 },
  process:  { innovate: 0.2, optimize: 0.5, repair: 0.3 },
  security: { innovate: 0.2, optimize: 0.3, repair: 0.5 },
  default:  { innovate: 0.3, optimize: 0.4, repair: 0.3 },
};

// Map skill names to categories
const SKILL_CATEGORIES = {
  'investigate': 'debug', 'qa': 'debug', 'qa-only': 'debug',
  'design-review': 'creative', 'design-consultation': 'creative',
  'design-shotgun': 'creative', 'office-hours': 'creative',
  'plan-ceo-review': 'creative', 'plan-design-review': 'creative',
  'ship': 'process', 'review': 'process', 'retro': 'process',
  'plan-eng-review': 'process', 'autoplan': 'process',
  'land-and-deploy': 'process', 'document-release': 'process',
  'cso': 'security', 'careful': 'security', 'guard': 'security',
  'benchmark': 'process', 'canary': 'process',
  'browse': 'debug', 'connect-chrome': 'debug',
  'codex': 'creative', 'freeze': 'process', 'unfreeze': 'process',
  'setup-browser-cookies': 'process', 'setup-deploy': 'process',
  'gstack-upgrade': 'process',
};

// --- Helpers ---

function stripToolNames(text) {
  let result = text;
  for (const [tool, replacement] of Object.entries(TOOL_MAP)) {
    // Match tool name as standalone word or in backticks
    result = result.replace(new RegExp('`?' + tool + '`?', 'g'), replacement);
  }
  // Strip $B references (browse binary)
  result = result.replace(/\$B\s+\w+/g, 'run the browser command');
  return result;
}

function parseFrontmatter(content) {
  const match = content.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return {};
  const fm = {};
  match[1].split('\n').forEach(line => {
    const m = line.match(/^(\w+):\s*(.+)/);
    if (m) fm[m[1].trim()] = m[2].trim();
  });
  return fm;
}

function extractThinDna(content, skillName) {
  // Try to find hand-crafted DNA first
  const handCraftedPath = path.join(HAND_CRAFTED_DIR, skillName, 'dna.md');
  if (fs.existsSync(handCraftedPath)) {
    return fs.readFileSync(handCraftedPath, 'utf8');
  }

  // Otherwise extract from SKILL.md
  const lines = content.split('\n');
  const h2Sections = [];
  let currentSection = null;

  for (let i = 0; i < lines.length; i++) {
    if (lines[i].match(/^## /)) {
      if (currentSection) h2Sections.push(currentSection);
      currentSection = { title: lines[i], lines: [], imperativeCount: 0 };
    } else if (currentSection) {
      currentSection.lines.push(lines[i]);
      // Count imperative verbs
      if (/\b(ask|evaluate|check|run|search|analyze|verify|test|review|scan|inspect|fix|debug|deploy|push|create|write|read|build|generate|produce|output)\b/i.test(lines[i])) {
        currentSection.imperativeCount++;
      }
    }
  }
  if (currentSection) h2Sections.push(currentSection);

  // Pick the section with most imperative instructions
  h2Sections.sort((a, b) => b.imperativeCount - a.imperativeCount);

  if (h2Sections.length > 0 && h2Sections[0].imperativeCount > 0) {
    const best = h2Sections[0];
    const dnaLines = [best.title, ...best.lines.slice(0, 50)];
    return stripToolNames(dnaLines.join('\n'));
  }

  // Fallback: use description
  const fm = parseFrontmatter(content);
  return fm.description || `AI agent skill: ${skillName}`;
}

function deriveSignals(skillName, description) {
  const signalMap = {
    'office-hours': ['pitch_evaluation', 'startup_diagnostic', 'idea_validation', 'investor_conversation'],
    'investigate': ['bug_report', 'error_diagnosis', 'root_cause_analysis', 'debugging'],
    'qa': ['qa_testing', 'bug_detection', 'site_verification', 'visual_regression'],
    'qa-only': ['qa_report', 'bug_detection', 'test_report'],
    'review': ['code_review', 'pr_review', 'diff_analysis', 'pre_merge_check'],
    'ship': ['deploy', 'release', 'pr_creation', 'version_bump'],
    'cso': ['security_audit', 'vulnerability_scan', 'owasp_check', 'threat_model'],
    'design-review': ['ui_review', 'visual_audit', 'design_consistency', 'ux_gaps'],
    'design-consultation': ['design_system', 'color_palette', 'typography', 'brand_identity'],
    'design-shotgun': ['design_exploration', 'variant_generation', 'visual_comparison'],
    'plan-ceo-review': ['scope_review', 'strategy_challenge', 'product_vision'],
    'plan-eng-review': ['architecture_review', 'test_coverage', 'edge_cases', 'performance'],
    'plan-design-review': ['design_plan_review', 'ui_ux_gaps', 'interaction_states'],
    'autoplan': ['auto_review', 'review_pipeline', 'plan_validation'],
    'benchmark': ['performance_test', 'regression_detection', 'page_load_time'],
    'canary': ['post_deploy_monitor', 'error_detection', 'performance_regression'],
    'codex': ['second_opinion', 'independent_review', 'cross_model_validation'],
    'land-and-deploy': ['merge_deploy', 'production_verify', 'ci_check'],
    'document-release': ['doc_update', 'changelog', 'readme_sync'],
    'retro': ['retrospective', 'team_review', 'work_patterns'],
    'careful': ['destructive_warning', 'safety_check', 'prod_guard'],
    'guard': ['safety_mode', 'directory_lock', 'destructive_prevention'],
    'freeze': ['edit_restriction', 'directory_scope', 'change_control'],
    'unfreeze': ['unlock_edits', 'remove_restriction'],
    'browse': ['browser_interaction', 'page_navigation', 'screenshot', 'form_test'],
    'connect-chrome': ['chrome_launch', 'headed_browser', 'live_debugging'],
    'setup-browser-cookies': ['cookie_import', 'auth_session', 'browser_login'],
    'setup-deploy': ['deploy_config', 'platform_detection', 'ci_setup'],
    'gstack-upgrade': ['version_upgrade', 'self_update'],
  };

  return signalMap[skillName] || [skillName.replace(/-/g, '_'), 'ai_skill'];
}

// --- Main ---

function main() {
  console.log('GStack-to-Gene Compiler');
  console.log('======================\n');

  // Read existing genes.json to preserve built-in Evolver genes
  let existingGenes = { version: 2, genes: [] };
  if (fs.existsSync(GENES_OUTPUT)) {
    try {
      existingGenes = JSON.parse(fs.readFileSync(GENES_OUTPUT, 'utf8'));
    } catch (e) {
      console.warn('Warning: could not parse existing genes.json, starting fresh');
    }
  }

  // Keep existing non-gstack genes
  const builtinGenes = existingGenes.genes.filter(g => !g.id.startsWith('gstack-'));

  // Find all SKILL.md files
  const skillDirs = fs.readdirSync(GSTACK_DIR).filter(name => {
    const skillPath = path.join(GSTACK_DIR, name, 'SKILL.md');
    return fs.existsSync(skillPath) && fs.statSync(path.join(GSTACK_DIR, name)).isDirectory();
  });

  console.log(`Found ${skillDirs.length} GStack skills\n`);

  const gstackGenes = [];

  for (const skillName of skillDirs) {
    const skillPath = path.join(GSTACK_DIR, skillName, 'SKILL.md');
    const content = fs.readFileSync(skillPath, 'utf8');
    const fm = parseFrontmatter(content);
    const category = SKILL_CATEGORIES[skillName] || 'default';
    const weights = CATEGORY_WEIGHTS[category] || CATEGORY_WEIGHTS.default;

    const dna = extractThinDna(content, skillName);
    const signals = deriveSignals(skillName, fm.description || '');

    const gene = {
      type: 'Gene',
      id: `gstack-${skillName}-v1`,
      category: category === 'default' ? 'optimize' : category === 'debug' ? 'repair' : category === 'security' ? 'repair' : category === 'creative' ? 'innovate' : 'optimize',
      signals_match: signals,
      preconditions: [`Signal matches ${skillName} capability`],
      strategy: dna.split('\n').filter(l => l.trim()).slice(0, 10).map(l => l.replace(/^#+\s*/, '').trim()),
      mutation_weights: weights,
      constraints: {
        max_files: 20,
        forbidden_paths: ['.git', 'node_modules'],
      },
      validation: ['node scripts/validate-suite.js'],
      dna: dna,
      _gstack_meta: {
        source_skill: skillName,
        source_description: fm.description || '',
        compiled_at: new Date().toISOString(),
      },
    };

    gstackGenes.push(gene);
    const dnaPreview = dna.substring(0, 60).replace(/\n/g, ' ');
    console.log(`  [${category.padEnd(8)}] ${skillName.padEnd(25)} -> gstack-${skillName}-v1  (${dna.length} chars DNA)`);
  }

  // Also add hand-crafted variants
  const variantsDir = path.join(HAND_CRAFTED_DIR, 'office-hours', 'variants');
  if (fs.existsSync(variantsDir)) {
    const variants = fs.readdirSync(variantsDir).filter(f => f.endsWith('.md'));
    for (const variant of variants) {
      const variantName = path.basename(variant, '.md');
      const variantDna = fs.readFileSync(path.join(variantsDir, variant), 'utf8');
      const variantWeights = {
        strict:  { innovate: 0.2, optimize: 0.5, repair: 0.3 },
        builder: { innovate: 0.6, optimize: 0.3, repair: 0.1 },
        speed:   { innovate: 0.3, optimize: 0.6, repair: 0.1 },
      };

      gstackGenes.push({
        type: 'Gene',
        id: `gstack-office-hours-v1-${variantName}`,
        category: variantName === 'strict' ? 'optimize' : variantName === 'builder' ? 'innovate' : 'optimize',
        signals_match: ['pitch_evaluation', 'startup_diagnostic', `${variantName}_mode`],
        preconditions: [`Office hours ${variantName} mode requested`],
        strategy: variantDna.split('\n').filter(l => l.trim()).slice(0, 8).map(l => l.replace(/^#+\s*/, '').trim()),
        mutation_weights: variantWeights[variantName] || CATEGORY_WEIGHTS.default,
        constraints: { max_files: 20, forbidden_paths: ['.git', 'node_modules'] },
        validation: ['node scripts/validate-suite.js'],
        dna: variantDna,
        _gstack_meta: {
          source_skill: 'office-hours',
          variant: variantName,
          compiled_at: new Date().toISOString(),
        },
      });
      console.log(`  [variant ] office-hours/${variantName.padEnd(17)} -> gstack-office-hours-v1-${variantName}`);
    }
  }

  // Merge: builtins + gstack genes
  const allGenes = [...builtinGenes, ...gstackGenes];

  const output = {
    version: 2,
    genes: allGenes,
  };

  fs.writeFileSync(GENES_OUTPUT, JSON.stringify(output, null, 2) + '\n', 'utf8');
  console.log(`\nWrote ${allGenes.length} genes (${builtinGenes.length} builtin + ${gstackGenes.length} gstack) to ${GENES_OUTPUT}`);
}

main();
