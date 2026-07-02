import * as vscode from 'vscode';
import { DraftReviewPanel } from './draftReviewPanel';
import { DeploymentService } from './deploymentService';
import { defaultAdaptiveRequest, OrchestrationEngine } from './orchestrationEngine';
import { DatabricksWorkspaceConnection, FinalSummary, OrchestrationMode, SqlConnectionSummary, WorkflowState } from './domain';
import { WorkspaceConnectionService } from './workspaceConnection';
import { SqlConnectionService } from './sqlConnectionService';
import { ReportService } from './reportService';

const LAST_REPORT_KEY = 'lakepilot.lastReportPath';

export function activate(context: vscode.ExtensionContext) {
	const draftPanel = new DraftReviewPanel(context);
	const workspaceService = new WorkspaceConnectionService();
	const deploymentService = new DeploymentService();
	const sqlConnectionService = new SqlConnectionService(context);
	const reportService = new ReportService();
	draftPanel.setApplyHandler((draft, state) => deploymentService.apply(draft, state));

	context.subscriptions.push(vscode.commands.registerCommand('lakepilot.runOrchestrationDemo', async () => {
		await runInteractive('work', draftPanel, workspaceService, sqlConnectionService, reportService, context);
	}));

	context.subscriptions.push(vscode.commands.registerCommand('lakepilot.plan', async () => {
		await runInteractive('plan', draftPanel, workspaceService, sqlConnectionService, reportService, context);
	}));

	context.subscriptions.push(vscode.commands.registerCommand('lakepilot.work', async () => {
		await runInteractive('work', draftPanel, workspaceService, sqlConnectionService, reportService, context);
	}));

	context.subscriptions.push(vscode.commands.registerCommand('lakepilot.showDraftReview', () => {
		draftPanel.reveal();
	}));

	context.subscriptions.push(vscode.commands.registerCommand('lakepilot.openLastReport', async () => {
		const reportPath = context.globalState.get<string>(LAST_REPORT_KEY);
		if (!reportPath) {
			void vscode.window.showWarningMessage('LakePilot has not generated a report yet. Run a plan or workflow first.');
			return;
		}
		const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(reportPath));
		await vscode.window.showTextDocument(doc, { preview: false });
	}));

	const participant = vscode.chat.createChatParticipant('lakepilot.orchestrator', async (request, _context, response, token) => {
		const command = request.command ?? 'work';
		if (!['plan', 'work', 'orchestrate'].includes(command)) {
			response.markdown(`Unknown LakePilot command: \`/${command}\`. Use \`/plan\` to review a plan or \`/work\` to generate drafts.`);
			return;
		}
		const mode: OrchestrationMode = command === 'plan' ? 'plan' : 'work';
		const workspace = await workspaceService.selectWorkspace();
		if (!workspace) {
			response.markdown('LakePilot needs a Databricks workspace selection before planning. No workspace was selected.');
			return;
		}
		const userPrompt = request.prompt?.trim() || await collectRequirement(mode);
		if (!userPrompt) {
			response.markdown('No LakePilot request was provided.');
			return;
		}

		const connection = await sqlConnectionService.maybeCollectConnection(userPrompt);

		response.markdown(`Starting LakePilot \`${mode}\` against ${workspace.workspaceName}. The Draft Review panel will show the adaptive plan and any approval gates.`);
		const state = await runLakePilot(userPrompt, workspace, mode, draftPanel, connection, stateUpdate => {
			if (!token.isCancellationRequested) {
				response.markdown(formatProgressUpdate(stateUpdate));
			}
		});

		if (state.finalSummary) {
			response.markdown(formatFinalSummary(state.finalSummary));
		}

		const reportPath = await reportService.writeReport(state);
		if (reportPath) {
			await context.globalState.update(LAST_REPORT_KEY, reportPath);
			draftPanel.setReportPath(reportPath);
			response.markdown(`\n**Report saved locally:** \`${reportPath}\`\n\nRun **LakePilot: Open Last Report** or use the "Open Local Report" button in the Draft Review panel to open it.`);
		}
	});
	participant.iconPath = new vscode.ThemeIcon('layers-active');
	context.subscriptions.push(participant);
}

export function deactivate() {}

async function runInteractive(
	mode: OrchestrationMode,
	draftPanel: DraftReviewPanel,
	workspaceService: WorkspaceConnectionService,
	sqlConnectionService: SqlConnectionService,
	reportService: ReportService,
	context: vscode.ExtensionContext
) {
	const workspace = await workspaceService.selectWorkspace();
	if (!workspace) {
		void vscode.window.showWarningMessage('LakePilot needs a Databricks workspace selection before planning.');
		return;
	}

	const request = await collectRequirement(mode);
	if (!request) {
		return;
	}

	const connection = await sqlConnectionService.maybeCollectConnection(request);
	const state = await runLakePilot(request, workspace, mode, draftPanel, connection);

	const reportPath = await reportService.writeReport(state);
	if (reportPath) {
		await context.globalState.update(LAST_REPORT_KEY, reportPath);
		draftPanel.setReportPath(reportPath);
		const choice = await vscode.window.showInformationMessage(`LakePilot report saved to ${reportPath}`, 'Open Report');
		if (choice === 'Open Report') {
			const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(reportPath));
			await vscode.window.showTextDocument(doc, { preview: false });
		}
	}
}

async function collectRequirement(mode: OrchestrationMode) {
	const suggestions = [
		'Create a clean report on JSON data from a GitHub raw URL. Generate a Databricks notebook that ingests, cleans, and prepares a report-ready table.',
		'Create a Databricks job pipeline for a CSV ingestion and transformation workflow.',
		'Prepare an external connection plan for a private API source and generate a parameterized ingestion notebook.',
		'Generate metadata mappings with primary keys, incremental strategy, and watermark columns for an existing Delta ingestion flow.',
		'Create a Power BI semantic model and visual plan from a clean Databricks Delta table.',
		'Write my own request',
	];
	const selected = await vscode.window.showQuickPick(suggestions, {
		placeHolder: mode === 'plan' ? 'What do you want LakePilot to plan?' : 'What do you want LakePilot to plan and draft?',
		ignoreFocusOut: true,
	});
	if (!selected) {
		return undefined;
	}

	return vscode.window.showInputBox({
		prompt: 'Describe what you need LakePilot to do. Mention data source, desired assets, and whether you want notebooks, jobs, metadata, Power BI, or connections.',
		value: selected === 'Write my own request' ? '' : selected,
		placeHolder: defaultAdaptiveRequest,
		ignoreFocusOut: true,
	});
}

async function runLakePilot(
	request: string,
	workspace: DatabricksWorkspaceConnection,
	mode: OrchestrationMode,
	draftPanel: DraftReviewPanel,
	connection?: SqlConnectionSummary,
	onStateChanged?: (state: WorkflowState) => void | Promise<void>
) {
	draftPanel.setStateObserver(onStateChanged);
	const engine = new OrchestrationEngine(request, workspace, mode, connection);
	const state = await engine.run(draftPanel);
	draftPanel.setStateObserver(undefined);

	if (state.status === 'completed') {
		void vscode.window.showInformationMessage(`LakePilot ${mode} completed.`);
	} else if (state.status === 'rejected') {
		void vscode.window.showWarningMessage('LakePilot orchestration stopped after a draft was rejected.');
	} else if (state.status === 'failed') {
		void vscode.window.showErrorMessage('LakePilot orchestration failed. Review the Draft Review panel for details.');
	}

	return state;
}

function formatProgressUpdate(state: WorkflowState) {
	const waiting = state.steps.find(step => step.status === 'waiting');
	const running = state.steps.find(step => step.status === 'running');
	const focus = waiting ?? running;
	if (!focus) {
		return `\n**LakePilot status:** ${state.status}`;
	}

	return `\n**LakePilot status:** ${state.status}\n\n${formatStepIcon(focus.status)} ${focus.label}: ${focus.detail ?? focus.status}`;
}

function formatFinalSummary(summary: FinalSummary) {
	return [
		'\n**LakePilot Final Summary**',
		'```json',
		JSON.stringify(summary.json, null, 2),
		'```',
		...summary.humanSummary.map(item => `- ${item}`),
	].join('\n');
}

function formatStepIcon(status: string) {
	if (status === 'completed') {
		return 'Done';
	}
	if (status === 'waiting') {
		return 'Waiting';
	}
	if (status === 'running') {
		return 'Running';
	}
	if (status === 'rejected') {
		return 'Rejected';
	}
	return 'Pending';
}
