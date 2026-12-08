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

interface ExportOptions {
  format: string;
  dir: string;
  output: string | undefined;
  install: string | undefined;
  force: boolean;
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
  .action(async (options: ExportOptions) => {
    const dir = resolve(options.dir);

    heading('Exporting agent');
    info(`Format: ${options.format}`);

    try {
      if (options.format === 'vibe' && !options.output) {
        const summary = installVibeExport(dir, { force: options.force });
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
          result = exportToClaudeCodeString(dir);
          break;
        case 'openai':
          result = exportToOpenAI(dir);
          break;
        case 'crewai':
          result = exportToCrewAI(dir);
          break;
        case 'openclaw':
          result = exportToOpenClawString(dir);
          break;
        case 'nanobot':
          result = exportToNanobotString(dir);
          break;
        case 'lyzr':
          result = exportToLyzrString(dir);
          break;
        case 'github':
          result = exportToGitHubString(dir);
          break;
        case 'copilot':
          result = exportToCopilotString(dir);
          break;
        case 'opencode':
          result = exportToOpenCodeString(dir);
          break;
        case 'cursor':
          result = exportToCursorString(dir);
          break;
        case 'gemini':
          result = exportToGeminiString(dir);
          break;
        case 'codex': {
          const install = parseInstallScope(options.install);
          const exported = exportToCodexBundle(dir, {
            outputDir: options.output,
            install,
          });
          success(`Exported ${exported.agentName} (${exported.mode}) to ${exported.outputDir}`);
          for (const file of exported.files) {
            console.log(`  ${file}`);
          }
          return;
        }
        case 'kiro':
          result = exportToKiroString(dir);
          break;
        case 'gitclaw':
          result = exportToGitclawString(dir);
          break;
        case 'antigravity': {
          const install = parseInstallScope(options.install);
          const exported = exportToAntigravity(dir, {
            outputDir: options.output,
            install,
          });
          success(`Exported ${exported.agentName} (${exported.mode}) to ${exported.outputDir}`);
          for (const file of exported.files) {
            console.log(`  ${file}`);
          }
          return;
        }
        case 'vibe':
          result = exportToVibeString(dir);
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
