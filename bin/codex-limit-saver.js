#!/usr/bin/env node

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const VERSION = "0.1.0";

const MODEL_TIERS = [
  { pattern: /mini|nano|small/i, tier: "light", risk: 1 },
  { pattern: /gpt-5\.5|gpt-5\.4|opus|frontier/i, tier: "frontier", risk: 3 },
  { pattern: /gpt-5|gpt-4\.1|sonnet/i, tier: "balanced", risk: 2 },
];

const EFFORT_RISK = new Map([
  ["none", 0],
  ["minimal", 0],
  ["low", 1],
  ["medium", 2],
  ["high", 3],
  ["xhigh", 4],
]);

function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    process.stdout.write(helpText());
    return;
  }

  if (args.version) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  const codexHome = resolve(args.codexHome ?? process.env.CODEX_HOME ?? join(homedir(), ".codex"));
  const repoRoot = resolve(args.repo ?? process.cwd());
  const report = buildReport({
    codexHome,
    includeSessions: args.includeSessions,
    repoRoot,
    sessionLimit: args.sessionLimit,
    task: args.task,
  });
  const output = args.json ? JSON.stringify(report, null, 2) : renderMarkdown(report);

  if (args.stdout) {
    process.stdout.write(`${output}\n`);
    return;
  }

  const outPath = resolve(repoRoot, args.out ?? (args.json ? "limit-saver.json" : "LIMIT_SAVER.md"));
  mkdirSync(resolve(outPath, ".."), { recursive: true });
  writeFileSync(outPath, `${output}\n`, "utf8");
  process.stdout.write(`Wrote ${relative(process.cwd(), outPath) || basename(outPath)}\n`);
}

function parseArgs(argv) {
  const parsed = {
    codexHome: null,
    help: false,
    includeSessions: true,
    json: false,
    out: null,
    repo: process.cwd(),
    sessionLimit: 40,
    stdout: false,
    task: "",
    version: false,
  };

  const taskParts = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === "--help" || arg === "-h") {
      parsed.help = true;
    } else if (arg === "--version" || arg === "-v") {
      parsed.version = true;
    } else if (arg === "--stdout") {
      parsed.stdout = true;
    } else if (arg === "--json") {
      parsed.json = true;
    } else if (arg === "--no-sessions") {
      parsed.includeSessions = false;
    } else if (arg === "--codex-home") {
      parsed.codexHome = nextValue(argv, (i += 1), "--codex-home");
    } else if (arg === "--repo") {
      parsed.repo = nextValue(argv, (i += 1), "--repo");
    } else if (arg === "--out") {
      parsed.out = nextValue(argv, (i += 1), "--out");
    } else if (arg === "--task") {
      parsed.task = nextValue(argv, (i += 1), "--task");
    } else if (arg === "--session-limit") {
      parsed.sessionLimit = Number.parseInt(nextValue(argv, (i += 1), "--session-limit"), 10);
      if (!Number.isInteger(parsed.sessionLimit) || parsed.sessionLimit < 1 || parsed.sessionLimit > 500) {
        fail("--session-limit must be an integer from 1 to 500.");
      }
    } else if (arg.startsWith("-")) {
      fail(`Unknown option: ${arg}`);
    } else {
      taskParts.push(arg);
    }
  }

  parsed.task = parsed.task || taskParts.join(" ").trim();
  return parsed;
}

function nextValue(argv, index, flag) {
  const value = argv[index];
  if (!value || value.startsWith("-")) {
    fail(`Missing value for ${flag}.`);
  }
  return value;
}

function buildReport({ codexHome, includeSessions, repoRoot, sessionLimit, task }) {
  const configPath = join(codexHome, "config.toml");
  const sessionIndexPath = join(codexHome, "session_index.jsonl");
  const config = readCodexConfig(configPath);
  const sessions = includeSessions ? readSessionIndex(sessionIndexPath, sessionLimit) : [];
  const configFindings = analyzeConfig(config);
  const sessionFindings = analyzeSessions(sessions);
  const recommendations = rankRecommendations([...configFindings, ...sessionFindings], config);
  const promptPack = buildPromptPack(task);
  const suggestedProfiles = buildSuggestedProfiles(config);

  return {
    generatedAt: new Date().toISOString(),
    privacy: {
      scanned: [
        existsSync(configPath) ? abbreviateHome(configPath) : null,
        includeSessions && existsSync(sessionIndexPath) ? abbreviateHome(sessionIndexPath) : null,
      ].filter(Boolean),
      skipped: [
        "auth.json",
        "full session transcripts",
        "SQLite logs",
        "generated images",
      ],
    },
    repo: {
      name: basename(repoRoot),
      root: abbreviateHome(repoRoot),
    },
    codex: {
      configPath: existsSync(configPath) ? abbreviateHome(configPath) : null,
      detectedModel: config.model ?? null,
      detectedReasoningEffort: config.model_reasoning_effort ?? config.reasoning_effort ?? null,
      enabledPlugins: config.enabledPlugins,
      trustedProjectCount: config.trustedProjectCount,
    },
    findings: [...configFindings, ...sessionFindings],
    recommendations,
    promptPack,
    suggestedProfiles,
  };
}

function readCodexConfig(configPath) {
  if (!existsSync(configPath)) {
    return {
      enabledPlugins: [],
      trustedProjectCount: 0,
    };
  }

  const content = readFileSync(configPath, "utf8");
  const values = {};
  const enabledPlugins = [];
  let trustedProjectCount = 0;
  let currentSection = "";

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const section = line.match(/^\[(.+)]$/);
    if (section) {
      currentSection = section[1];
      if (currentSection.startsWith("projects.")) trustedProjectCount += 1;
      continue;
    }

    const pair = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/);
    if (!pair) continue;

    const key = pair[1];
    const value = parseTomlScalar(pair[2]);
    if (!currentSection && key) {
      values[key] = value;
    }
    if (currentSection.startsWith("plugins.") && key === "enabled" && value === true) {
      enabledPlugins.push(currentSection.replace(/^plugins\./, "").replaceAll('"', ""));
    }
  }

  return {
    ...values,
    enabledPlugins,
    trustedProjectCount,
  };
}

function parseTomlScalar(value) {
  const trimmed = value.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^".*"$/.test(trimmed)) return trimmed.slice(1, -1);
  if (/^\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);
  return trimmed;
}

function readSessionIndex(sessionIndexPath, limit) {
  if (!existsSync(sessionIndexPath)) return [];

  return readFileSync(sessionIndexPath, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(-limit)
    .map((line) => {
      try {
        const parsed = JSON.parse(line);
        return {
          id: parsed.id,
          threadName: parsed.thread_name ?? "",
          updatedAt: parsed.updated_at ?? null,
        };
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function analyzeConfig(config) {
  const findings = [];
  const model = config.model ?? "";
  const effort = config.model_reasoning_effort ?? config.reasoning_effort ?? "";
  const modelTier = classifyModel(model);
  const effortRisk = EFFORT_RISK.get(String(effort).toLowerCase()) ?? null;

  if (!model) {
    findings.push({
      id: "missing-model",
      severity: "info",
      title: "No default model found",
      detail: "Codex Limit Saver could not detect a default model in config.toml.",
      suggestion: "Set an explicit default model so expensive choices are intentional.",
    });
  } else if (modelTier.risk >= 3) {
    findings.push({
      id: "frontier-default-model",
      severity: "high",
      title: "Frontier model is the default",
      detail: `Default model appears to be ${model}. That is a great choice for hard work, but wasteful for small edits and repo scouting.`,
      suggestion: "Use a lighter model/profile for read-only scouting, docs, simple tests, and tiny patches; escalate only when stuck.",
    });
  } else if (modelTier.risk === 2) {
    findings.push({
      id: "balanced-default-model",
      severity: "medium",
      title: "Balanced model is doing every job",
      detail: `Default model appears to be ${model}. It may be more capability than needed for simple, bounded tasks.`,
      suggestion: "Keep this as the daily driver, but route trivial tasks to a lighter profile.",
    });
  }

  if (effortRisk !== null && effortRisk >= 3) {
    findings.push({
      id: "high-reasoning-default",
      severity: "high",
      title: "High reasoning effort is the default",
      detail: `Default reasoning effort is ${effort}. That can be useful, but it is usually overkill for search, formatting, docs, and simple fixes.`,
      suggestion: "Use low or medium effort for most small tasks; reserve high/xhigh for ambiguous debugging and architecture.",
    });
  }

  if (modelTier.risk >= 2 || (effortRisk !== null && effortRisk >= 2)) {
    findings.push({
      id: "fast-mode-cost-caution",
      severity: "medium",
      title: "Fast mode is not free mode",
      detail: "Fast/convenience workflows can hide how much context and reasoning you are spending, especially when paired with a strong model or medium/high effort.",
      suggestion: "Use fast mode for tiny bounded tasks only; for fuzzy work, split into scout, patch, and verify prompts.",
    });
  }

  if (config.enabledPlugins?.length > 5) {
    findings.push({
      id: "many-plugins-enabled",
      severity: "medium",
      title: "Many plugins are enabled",
      detail: `${config.enabledPlugins.length} plugins are enabled. More tool surface can invite broader planning and longer sessions.`,
      suggestion: "Start tasks by naming only the needed tool or workflow, and avoid asking the agent to explore every available connector.",
    });
  }

  if (config.trustedProjectCount > 6) {
    findings.push({
      id: "many-trusted-projects",
      severity: "low",
      title: "Many trusted projects",
      detail: `${config.trustedProjectCount} projects are trusted. This is not a cost bug by itself, but it can make accidental broad work easier.`,
      suggestion: "Mention the exact repo/path in prompts and tell Codex which folders are out of scope.",
    });
  }

  return findings;
}

function classifyModel(model) {
  for (const tier of MODEL_TIERS) {
    if (tier.pattern.test(model)) return tier;
  }
  return { tier: "unknown", risk: 2 };
}

function analyzeSessions(sessions) {
  if (!sessions.length) {
    return [{
      id: "no-session-index",
      severity: "info",
      title: "No session titles scanned",
      detail: "No recent session titles were found or session scanning was disabled.",
      suggestion: "Run with session scanning enabled to detect vague-task habits without reading transcripts.",
    }];
  }

  const findings = [];
  const vagueTitles = sessions.filter((session) => looksVague(session.threadName));
  const buildTitles = sessions.filter((session) => /\b(build|create|make|design|implement)\b/i.test(session.threadName));
  const fixTitles = sessions.filter((session) => /\b(fix|debug|repair|broken|error)\b/i.test(session.threadName));

  if (vagueTitles.length >= Math.max(3, Math.ceil(sessions.length * 0.25))) {
    findings.push({
      id: "vague-session-titles",
      severity: "medium",
      title: "Recent tasks look broad or underspecified",
      detail: `${vagueTitles.length} of ${sessions.length} recent session titles look broad, vague, or verb-only.`,
      suggestion: "Start with a small scout prompt: ask Codex to inspect likely files and return a plan before editing.",
    });
  }

  if (buildTitles.length >= Math.max(4, Math.ceil(sessions.length * 0.3))) {
    findings.push({
      id: "many-build-sessions",
      severity: "medium",
      title: "Lots of net-new build sessions",
      detail: `${buildTitles.length} of ${sessions.length} recent titles are build/create/design style tasks.`,
      suggestion: "Split big builds into scout, scaffold, one feature slice, then verify. This reduces context drift.",
    });
  }

  if (fixTitles.length >= 3) {
    findings.push({
      id: "debug-loop-risk",
      severity: "low",
      title: "Debug loops may be eating context",
      detail: `${fixTitles.length} recent titles look like fix/debug work.`,
      suggestion: "Use a reproduce-first prompt and require the failing command/error before edits.",
    });
  }

  return findings;
}

function looksVague(title) {
  const clean = title.trim();
  if (!clean) return true;
  const words = clean.split(/\s+/);
  return (
    words.length <= 3 ||
    /\b(help|work on|fix it|make it|improve|update|change|stuff|thing|app|site)\b/i.test(clean) ||
    /^(build|create|make|fix|update|work on)\b/i.test(clean)
  );
}

function rankRecommendations(findings, config) {
  const recommendations = [
    {
      title: "Default to scout-patch-verify",
      reason: "Most wasted usage comes from asking one agent turn to discover, design, edit, and verify everything at once.",
      action: "Use the generated Scout prompt first, then run a small Patch prompt once the files and acceptance criteria are clear.",
    },
    {
      title: "Use lower effort for bounded chores",
      reason: "Docs, formatting, renames, simple tests, and small CLI flags rarely need maximum reasoning.",
      action: "Start with low or medium reasoning effort; escalate only if the first attempt surfaces real ambiguity.",
    },
    {
      title: "Cap the blast radius in every prompt",
      reason: "Agents spend context when they explore unrelated files.",
      action: "Name the repo, likely files, files to avoid, verification command, and exact done condition.",
    },
  ];

  if (classifyModel(config.model ?? "").risk >= 3) {
    recommendations.unshift({
      title: "Stop using the frontier model as the default for tiny tasks",
      reason: "A frontier default is convenient, but small edits do not always need the strongest model.",
      action: "Create a cheap profile for scouting and small patches, then switch up only for complex debugging or architecture.",
    });
  }

  if (findings.some((finding) => finding.id === "many-plugins-enabled")) {
    recommendations.push({
      title: "Name the connector only when needed",
      reason: "Broad tool availability can tempt the agent into extra discovery.",
      action: "Say things like 'do not use GitHub/Drive/browser unless needed' or explicitly name the one connector needed.",
    });
  }

  return recommendations;
}

function buildPromptPack(task) {
  const goal = task || "<one small task>";
  return {
    scout: `Scout only. Goal: ${goal}\n\nInspect the smallest likely set of files. Do not edit. Return:\n- likely files\n- current behavior\n- smallest implementation plan\n- risks or unknowns\n- exact verification command`,
    patch: `Patch only. Goal: ${goal}\n\nUse the scout result as scope. Edit only the necessary files. Avoid unrelated refactors. Add focused tests only if behavior changes. Stop after the smallest working change.`,
    verify: `Verify only. Goal: ${goal}\n\nRun the agreed verification command. If it fails, summarize the failing output and propose the smallest next fix. Do not make a second broad pass.`,
    oneShot: `Small-task mode. Goal: ${goal}\n\nBefore editing, identify likely files and the done condition in 5 bullets or fewer. Then make the smallest scoped change, run the most relevant check, and summarize changed files plus remaining risk.`,
  };
}

function buildSuggestedProfiles(config) {
  const currentModel = config.model ?? "<current default model>";
  return {
    cheapScout: {
      purpose: "Read-only file discovery, docs, simple explanations, and planning.",
      model: "<your lightest capable model>",
      reasoningEffort: "low",
      promptRule: "No edits. Return likely files, plan, risk, and verification command.",
    },
    everydayPatch: {
      purpose: "Small bounded edits where the likely files are already known.",
      model: currentModel,
      reasoningEffort: "medium",
      promptRule: "Edit only necessary files. Stop after the smallest working change.",
    },
    hardProblem: {
      purpose: "Ambiguous bugs, architecture decisions, migrations, and high-risk code.",
      model: currentModel,
      reasoningEffort: "high",
      promptRule: "Use only after scout/patch fails or the task is clearly complex.",
    },
  };
}

function renderMarkdown(report) {
  return `# Codex Limit Saver

## Summary
- Default model: ${report.codex.detectedModel ? `\`${report.codex.detectedModel}\`` : "not detected"}
- Default reasoning effort: ${report.codex.detectedReasoningEffort ? `\`${report.codex.detectedReasoningEffort}\`` : "not detected"}
- Enabled plugins: ${report.codex.enabledPlugins.length}
- Trusted projects: ${report.codex.trustedProjectCount}

## Privacy
Scanned:
${renderList(report.privacy.scanned)}

Skipped:
${renderList(report.privacy.skipped)}

## Findings
${renderFindings(report.findings)}

## Recommendations
${renderRecommendations(report.recommendations)}

## Suggested Profiles
${renderProfiles(report.suggestedProfiles)}

## Small Task Prompts

### Scout
\`\`\`text
${report.promptPack.scout}
\`\`\`

### Patch
\`\`\`text
${report.promptPack.patch}
\`\`\`

### Verify
\`\`\`text
${report.promptPack.verify}
\`\`\`

### One-Shot Small Task
\`\`\`text
${report.promptPack.oneShot}
\`\`\`
`;
}

function renderFindings(findings) {
  if (!findings.length) return "- No obvious limit-saving opportunities found.";
  return findings.map((finding) => `- **${finding.severity.toUpperCase()}** ${finding.title}: ${finding.detail}\n  Suggestion: ${finding.suggestion}`).join("\n");
}

function renderRecommendations(recommendations) {
  return recommendations.map((recommendation) => `- **${recommendation.title}**: ${recommendation.reason}\n  Action: ${recommendation.action}`).join("\n");
}

function renderProfiles(profiles) {
  return Object.entries(profiles)
    .map(([name, profile]) => `- **${name}**: ${profile.purpose}\n  Model: \`${profile.model}\`; effort: \`${profile.reasoningEffort}\`\n  Rule: ${profile.promptRule}`)
    .join("\n");
}

function renderList(items) {
  if (!items.length) return "- None";
  return items.map((item) => `- ${item}`).join("\n");
}

function abbreviateHome(path) {
  const home = homedir();
  return path.startsWith(home) ? path.replace(home, "~") : path;
}

function helpText() {
  return `Codex Limit Saver ${VERSION}

Scan Codex config/session habits and generate smaller prompts.

Usage:
  codex-limit-saver
  codex-limit-saver "fix mobile nav overlap" --stdout
  codex-limit-saver --task "add a --json flag" --json --stdout
  codex-limit-saver --codex-home ~/.codex --no-sessions

Options:
  --codex-home <path>     Codex home directory. Defaults to CODEX_HOME or ~/.codex.
  --repo <path>           Repo to write the report into. Defaults to current directory.
  --out <path>            Output path. Defaults to LIMIT_SAVER.md or limit-saver.json.
  --task <text>           Generate prompt pack for a specific task.
  --session-limit <n>     Number of recent session titles to scan, 1-500. Defaults to 40.
  --no-sessions           Skip session title scanning.
  --json                  Write or print structured JSON instead of markdown.
  --stdout                Print instead of writing a file.
  -h, --help              Show this help.
  -v, --version           Show the version.
`;
}

function fail(message) {
  process.stderr.write(`codex-limit-saver: ${message}\n`);
  process.exit(1);
}

const isDirectRun = process.argv[1] === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main();
}

export {
  analyzeConfig,
  analyzeSessions,
  buildPromptPack,
  buildReport,
  classifyModel,
  readCodexConfig,
  renderMarkdown,
};
