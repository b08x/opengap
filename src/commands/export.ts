import { Command } from 'commander';
import { resolve } from 'node:path';
import { error, heading, info, success, warn } from '../utils/format.js';
import {
  exportToSystemPrompt,
  exportToClaudeCodeString,
  exportToOpenAI,
  exportToCrewAI,
  exportToOpenClawString,
  exportToNanobotString,
  exportToCopilotString,
  exportToOpenCodeString,
  exportToCursorString,
  exportToGeminiString,
  exportToCodexBundle,
  type CodexInstallScope,
  exportToKiroString,
  exportToGitclawString,
  exportToAntigravity,
  type AntigravityInstallScope,
  exportToVibeString,
  installVibeExport,
} from '../adapters/index.js';
import { exportToLyzrString } from '../adapters/lyzr.js';
import { exportToGitHubString } from '../adapters/github.js';
import { discoverModels } from '../utils/model-discovery.js';
import {
  extractAgentModelTargets,
  resolveModelsForExport,
  type ExportModelOverrides,
} from '../utils/model-adaptation.js';
import { runModelWizard } from '../utils/model-wizard.js';

const SUPPORTED_FORMATS = new Set([
  'system-prompt',
  'claude-code',
  'openai',
  'crewai',
  'openclaw',
  'nanobot',
  'lyzr',
  'github',
  'copilot',
  'opencode',
  'cursor',
  'gemini',
  'codex',
  'kiro',
  'gitclaw',
  'antigravity',
  'vibe',
]);

interface ExportOptions {
  format: string;
  dir: string;
  output: string | undefined;
  install: string | undefined;
  force: boolean;
  wizard: boolean;
  interactive: boolean;
  yes: boolean;
  model: string | undefined;
}

function parseInstallScope(install: string | undefined): (CodexInstallScope & AntigravityInstallScope) | undefined {
  if (install === undefined) return undefined;
  if (install !== 'workspace' && install !== 'global') {
    error(`Invalid --install scope: ${install}`);
    info('Supported scopes: workspace, global');
    process.exit(1);
  }
  return install;
}

export const exportCommand = new Command('export')
  .description('Export agent to other formats')
  .requiredOption('-f, --format <format>', 'Export format (system-prompt, claude-code, openai, crewai, openclaw, nanobot, lyzr, github, copilot, opencode, cursor, gemini, codex, kiro, gitclaw, antigravity, vibe)')
  .option('-d, --dir <dir>', 'Agent directory', '.')
  .option('-o, --output <output>', 'Output file or directory path')
  .option('--install <scope>', 'Install target for codex/antigravity format (workspace, global)')
  .option('--force', 'Overwrite differing files when installing to Vibe home', false)
  .option('--wizard', 'Launch interactive model chooser wizard', false)
  .option('--no-interactive', 'Disable interactive prompts and auto-adapt models')
  .option('-y, --yes', 'Accept deterministic auto-adapted models without prompting', false)
  .option('-m, --model <id>', 'Override model ID for all exported agents')
  .action(async (options: ExportOptions) => {
    const dir = resolve(options.dir);

    heading('Exporting agent');
    info(`Format: ${options.format}`);

    if (!SUPPORTED_FORMATS.has(options.format)) {
      error(`Unknown format: ${options.format}`);
      info('Supported formats: system-prompt, claude-code, openai, crewai, openclaw, nanobot, lyzr, github, copilot, opencode, cursor, gemini, codex, kiro, gitclaw, antigravity, vibe');
      process.exit(1);
    }

    try {
      let modelOverrides: ExportModelOverrides = {};
      if (options.format !== 'system-prompt') {
        const targets = extractAgentModelTargets(dir);
        const discovery = options.model
          ? { providers: [], models: [], checkedSources: { configPaths: [], envVars: [], localEndpoints: [] } }
          : await discoverModels({ format: options.format });
        const noInteractive = options.interactive === false || Boolean(options.yes);

        modelOverrides = await resolveModelsForExport({
          format: options.format,
          targets,
          discovery,
          explicitModel: options.model,
          wizard: options.wizard,
          noInteractive,
          runWizard: ctx => runModelWizard(ctx),
        });
      }

      if (options.format === 'vibe' && !options.output) {
        const summary = installVibeExport(dir, { force: options.force, modelOverrides });
        success(`Exported vibe (${summary.mode}) to ${summary.vibeHome}`);
        if (summary.pluginName) {
          info(`Plugin: ${summary.pluginName} (namespace: ${summary.toolNamespace})`);
        }
        info(`Launch lead with: vibe --agent ${summary.leadName}`);
        info(
          `Files: ${summary.written.length} written, ${summary.overwritten.length} overwritten, ${summary.skippedIdentical.length} unchanged`,
        );
        for (const skipped of summary.skippedAssets) {
          warn(`Skipped ${skipped.source}: ${skipped.reason}`);
        }
        return;
      }

      let result: string;

      switch (options.format) {
        case 'system-prompt':
          result = exportToSystemPrompt(dir);
          break;
        case 'claude-code':
          result = exportToClaudeCodeString(dir, modelOverrides);
          break;
        case 'openai':
          result = exportToOpenAI(dir, modelOverrides);
          break;
        case 'crewai':
          result = exportToCrewAI(dir, modelOverrides);
          break;
        case 'openclaw':
          result = exportToOpenClawString(dir, modelOverrides);
          break;
        case 'nanobot':
          result = exportToNanobotString(dir, modelOverrides);
          break;
        case 'lyzr':
          result = exportToLyzrString(dir, modelOverrides);
          break;
        case 'github':
          result = exportToGitHubString(dir, modelOverrides);
          break;
        case 'copilot':
          result = exportToCopilotString(dir, modelOverrides);
          break;
        case 'opencode':
          result = exportToOpenCodeString(dir, modelOverrides);
          break;
        case 'cursor':
          result = exportToCursorString(dir, modelOverrides);
          break;
        case 'gemini':
          result = exportToGeminiString(dir, modelOverrides);
          break;
        case 'codex': {
          const install = parseInstallScope(options.install);
          const exported = exportToCodexBundle(dir, {
            outputDir: options.output,
            install,
            modelOverrides,
          });
          success(`Exported ${exported.agentName} (${exported.mode}) to ${exported.outputDir}`);
          for (const file of exported.files) {
            console.log(`  ${file}`);
          }
          return;
        }
        case 'kiro':
          result = exportToKiroString(dir, modelOverrides);
          break;
        case 'gitclaw':
          result = exportToGitclawString(dir, modelOverrides);
          break;
        case 'antigravity': {
          const install = parseInstallScope(options.install);
          const exported = exportToAntigravity(dir, {
            outputDir: options.output,
            install,
            modelOverrides,
          });
          success(`Exported ${exported.agentName} (${exported.mode}) to ${exported.outputDir}`);
          for (const file of exported.files) {
            console.log(`  ${file}`);
          }
          return;
        }
        case 'vibe':
          result = exportToVibeString(dir, modelOverrides);
          break;
        default:
          error(`Unknown format: ${options.format}`);
          info('Supported formats: system-prompt, claude-code, openai, crewai, openclaw, nanobot, lyzr, github, copilot, opencode, cursor, gemini, codex, kiro, gitclaw, antigravity, vibe');
          process.exit(1);
      }

      if (options.output) {
        const { writeFileSync } = await import('node:fs');
        writeFileSync(resolve(options.output), result, 'utf-8');
        success(`Exported to ${options.output}`);
      } else {
        console.log(result);
      }
    } catch (e) {
      error((e as Error).message);
      process.exit(1);
    }
  });
