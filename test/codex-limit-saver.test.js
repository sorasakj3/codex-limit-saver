import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  analyzeConfig,
  analyzeSessions,
  buildPromptPack,
  classifyModel,
  renderMarkdown,
} from "../bin/codex-limit-saver.js";

describe("Codex Limit Saver", () => {
  it("classifies frontier models as higher risk", () => {
    assert.equal(classifyModel("gpt-5.5").tier, "frontier");
    assert.equal(classifyModel("gpt-5.4-mini").tier, "light");
  });

  it("flags expensive default config habits", () => {
    const findings = analyzeConfig({
      model: "gpt-5.5",
      model_reasoning_effort: "high",
      enabledPlugins: new Array(7).fill("plugin"),
      trustedProjectCount: 8,
    });

    assert.ok(findings.some((finding) => finding.id === "frontier-default-model"));
    assert.ok(findings.some((finding) => finding.id === "high-reasoning-default"));
    assert.ok(findings.some((finding) => finding.id === "fast-mode-cost-caution"));
    assert.ok(findings.some((finding) => finding.id === "many-plugins-enabled"));
  });

  it("detects broad session title habits without reading transcripts", () => {
    const findings = analyzeSessions([
      { threadName: "Build app" },
      { threadName: "Fix it" },
      { threadName: "Make dashboard" },
      { threadName: "Add focused CLI tests" },
    ]);

    assert.ok(findings.some((finding) => finding.id === "vague-session-titles"));
  });

  it("builds a scout-patch-verify prompt pack", () => {
    const pack = buildPromptPack("add a --json flag");
    assert.match(pack.scout, /Do not edit/);
    assert.match(pack.patch, /Edit only/);
    assert.match(pack.verify, /Verify only/);
  });

  it("renders markdown report", () => {
    const markdown = renderMarkdown({
      codex: {
        detectedModel: "gpt-5.5",
        detectedReasoningEffort: "high",
        enabledPlugins: ["github"],
        trustedProjectCount: 1,
      },
      findings: [],
      privacy: {
        scanned: ["~/.codex/config.toml"],
        skipped: ["auth.json"],
      },
      promptPack: buildPromptPack("fix bug"),
      recommendations: [{
        title: "Use smaller prompts",
        reason: "Long prompts drift.",
        action: "Split the task.",
      }],
      suggestedProfiles: {
        cheapScout: {
          purpose: "Read-only planning.",
          model: "<your lightest capable model>",
          reasoningEffort: "low",
          promptRule: "No edits.",
        },
      },
    });

    assert.match(markdown, /# Codex Limit Saver/);
    assert.match(markdown, /Suggested Profiles/);
    assert.match(markdown, /Small Task Prompts/);
  });
});
