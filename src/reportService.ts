import * as fs from 'fs/promises';
import * as path from 'path';
import * as vscode from 'vscode';
import { WorkflowState } from './domain';

/**
 * Writes a locally discoverable Markdown report summarizing a completed (or stopped) LakePilot
 * run: the plan, workspace/connection context, step timeline, every draft's approval status,
 * artifacts, warnings, and the final summary. This is the "one prompt in, report you can open"
 * deliverable requested for the end-to-end flow.
 */
export class ReportService {
	async writeReport(state: WorkflowState): Promise<string | undefined> {
		const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		if (!folder) {
			return undefined;
		}

		const config = vscode.workspace.getConfiguration('lakepilot');
		const sub = config.get<string>('reports.outputFolder', '.lakepilot/reports');
		const dir = path.join(folder, sub);
		await fs.mkdir(dir, { recursive: true });

		const stamp = state.updatedAt.replace(/[:.]/g, '-');
		const filePath = path.join(dir, `lakepilot-report-${stamp}.md`);
		await fs.writeFile(filePath, this.buildMarkdown(state), 'utf8');
		return filePath;
	}

	private buildMarkdown(state: WorkflowState): string {
		const lines: string[] = [];
		lines.push('# LakePilot Run Report');
		lines.push('');
		lines.push(`- **Status:** ${state.status}`);
		lines.push(`- **Request:** ${state.request}`);
		lines.push(`- **Workspace:** ${state.workspace?.workspaceName ?? 'n/a'} (${state.workspace?.host ?? 'n/a'})`);
		if (state.plan?.connection) {
			const connection = state.plan.connection;
			lines.push(`- **SQL Connection:** ${connection.hostname}/${connection.database} as ${connection.username} (password kept in VS Code Secret Storage; never exposed to the LLM).`);
		}
		lines.push(`- **Started:** ${state.createdAt}`);
		lines.push(`- **Finished:** ${state.updatedAt}`);
		lines.push('');

		if (state.plan) {
			lines.push('## Plan');
			lines.push(`Interpreted intent: ${state.plan.intent.scenario}`);
			lines.push('');
			lines.push('| Step | Agent | Reason |');
			lines.push('| --- | --- | --- |');
			for (const step of state.plan.steps) {
				lines.push(`| ${escapeCell(step.label)} | ${escapeCell(step.agentName)} | ${escapeCell(step.reason)} |`);
			}
			lines.push('');
		}

		lines.push('## Workflow Steps');
		lines.push('| Step | Status | Detail |');
		lines.push('| --- | --- | --- |');
		for (const step of state.steps) {
			lines.push(`| ${escapeCell(step.label)} | ${step.status} | ${escapeCell(step.detail ?? '')} |`);
		}
		lines.push('');

		lines.push('## Drafts & Approvals');
		if (!state.drafts.length) {
			lines.push('_No drafts were produced._');
		}
		for (const draft of state.drafts) {
			lines.push(`### ${draft.title}`);
			lines.push(`- Type: ${draft.draftType}`);
			lines.push(`- Agent: ${draft.agentName}`);
			lines.push(`- Status: ${draft.status}`);
			if (draft.applyResult) {
				lines.push(`- Deployment: ${draft.applyResult.status} -> ${draft.applyResult.outputFolder}/${draft.applyResult.target}`);
				lines.push(`- Files written: ${draft.applyResult.writtenFiles.length}`);
			}
			lines.push('');
		}

		lines.push('## Artifacts');
		if (!state.artifacts.length) {
			lines.push('_No artifacts were produced._');
		}
		for (const artifact of state.artifacts) {
			lines.push(`- **${artifact.name}** (${artifact.type} by ${artifact.agentName}): ${artifact.summary}`);
		}
		lines.push('');

		if (state.warnings.length) {
			lines.push('## Warnings');
			for (const warning of state.warnings) {
				lines.push(`- ${warning}`);
			}
			lines.push('');
		}

		if (state.finalSummary) {
			lines.push('## Final Summary');
			for (const item of state.finalSummary.humanSummary) {
				lines.push(`- ${item}`);
			}
			lines.push('');
			lines.push('```json');
			lines.push(JSON.stringify(state.finalSummary.json, null, 2));
			lines.push('```');
			lines.push('');
		}

		lines.push('_Generated locally by LakePilot. No cloud resources were mutated without an explicit Apply & Deploy action._');
		return lines.join('\n');
	}
}

function escapeCell(value: string): string {
	return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}
