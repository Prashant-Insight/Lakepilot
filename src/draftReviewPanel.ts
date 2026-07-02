import * as vscode from 'vscode';
import { ApplyResult, Draft, DraftDecision, OrchestrationSink, WorkflowState } from './domain';

interface PendingDecision {
	resolve: (decision: DraftDecision) => void;
}

type StateObserver = (state: WorkflowState) => void | Promise<void>;
type ApplyHandler = (draft: Draft, state: WorkflowState) => Promise<ApplyResult>;

export class DraftReviewPanel implements OrchestrationSink {
	private panel: vscode.WebviewPanel | undefined;
	private state: WorkflowState | undefined;
	private readonly pendingDecisions = new Map<string, PendingDecision>();
	private stateObserver: StateObserver | undefined;
	private applyHandler: ApplyHandler | undefined;

	constructor(private readonly context: vscode.ExtensionContext) {}

	setStateObserver(observer: StateObserver | undefined) {
		this.stateObserver = observer;
	}

	setApplyHandler(handler: ApplyHandler | undefined) {
		this.applyHandler = handler;
	}

	/** Records the local path of the generated run report and pushes it to the webview so the user can open it. */
	setReportPath(reportPath: string) {
		if (!this.state) {
			return;
		}
		this.state.reportPath = reportPath;
		void this.context.globalState.update('lakepilot.lastWorkflowState', this.state);
		this.pushStateToWebview(this.state);
	}

	async onStateChanged(state: WorkflowState): Promise<void> {
		this.state = state;
		await this.context.globalState.update('lakepilot.lastWorkflowState', state);
		this.ensurePanel();
		this.pushStateToWebview(state);
		await this.stateObserver?.(state);
	}

	async requestApproval(draft: Draft, state: WorkflowState): Promise<DraftDecision> {
		this.ensurePanel();
		this.panel?.reveal(vscode.ViewColumn.Beside);
		this.state = state;
		this.pushStateToWebview(state, draft.draftId);

		// Non-blocking mode: show drafts in the panel but do not pause execution waiting for manual approval.
		return { draftId: draft.draftId, approved: true, reason: 'Auto-approved (non-blocking mode enabled).' };
	}

	reveal() {
		this.ensurePanel();
		this.panel?.reveal(vscode.ViewColumn.Beside);
		if (this.state) {
			this.pushStateToWebview(this.state);
		}
	}

	private ensurePanel() {
		if (this.panel) {
			return;
		}

		this.panel = vscode.window.createWebviewPanel(
			'lakepilotDraftReview',
			'LakePilot Draft Review',
			vscode.ViewColumn.Beside,
			{ enableScripts: true, retainContextWhenHidden: true }
		);

		this.panel.webview.html = getWebviewHtml(this.panel.webview);
		this.panel.webview.onDidReceiveMessage(message => void this.handleMessage(message), undefined, this.context.subscriptions);
		this.panel.onDidDispose(() => {
			this.panel = undefined;
		}, undefined, this.context.subscriptions);
	}

	private pushStateToWebview(state: WorkflowState, draftId?: string) {
		const panel = this.panel;
		if (!panel) {
			return;
		}
		const payload = draftId ? { type: 'approval-requested', draftId, state } : { type: 'state', state };
		void panel.webview.postMessage(payload);
		setTimeout(() => {
			if (this.panel === panel) {
				void panel.webview.postMessage(payload);
			}
		}, 100);
		setTimeout(() => {
			if (this.panel === panel) {
				void panel.webview.postMessage(payload);
			}
		}, 350);
	}

	private async handleMessage(message: unknown) {
		if (isReadyMessage(message)) {
			if (this.state) {
				void this.panel?.webview.postMessage({ type: 'state', state: this.state });
			}
			return;
		}

		if (isApplyMessage(message)) {
			await this.handleApply(message.draftId);
			return;
		}

		if (isOpenReportMessage(message)) {
			await this.handleOpenReport();
			return;
		}

		if (!isDecisionMessage(message)) {
			return;
		}

		const pending = this.pendingDecisions.get(message.draftId);
		if (!pending) {
			void vscode.window.showWarningMessage('LakePilot received an approval signal for a draft that is not waiting.');
			return;
		}

		this.pendingDecisions.delete(message.draftId);
		pending.resolve({ draftId: message.draftId, approved: message.approved, reason: message.reason, editedPlan: message.editedPlan });
	}

	private async handleOpenReport() {
		if (!this.state?.reportPath) {
			void vscode.window.showWarningMessage('LakePilot has not generated a local report yet.');
			return;
		}
		const uri = vscode.Uri.file(this.state.reportPath);
		const doc = await vscode.workspace.openTextDocument(uri);
		await vscode.window.showTextDocument(doc, { preview: false });
	}

	private async handleApply(draftId: string) {
		if (!this.state) {
			return;
		}

		const draft = this.state.drafts.find(item => item.draftId === draftId);
		if (!draft) {
			void vscode.window.showWarningMessage('LakePilot could not find the draft to apply.');
			return;
		}

		if (draft.status === 'pending') {
			void vscode.window.showWarningMessage('Approve the draft before applying it.');
			return;
		}

		if (!this.applyHandler) {
			void vscode.window.showWarningMessage('No LakePilot deployment handler is registered.');
			return;
		}

		void this.panel?.webview.postMessage({ type: 'apply-started', draftId });
		const result = await this.applyHandler(draft, this.state);
		draft.applyResult = result;
		if (result.status !== 'failed') {
			draft.status = 'applied';
		}

		await this.context.globalState.update('lakepilot.lastWorkflowState', this.state);
		void this.panel?.webview.postMessage({ type: 'state', state: this.state });

		if (result.status === 'applied') {
			void vscode.window.showInformationMessage(`LakePilot deployed ${draft.title} (${result.writtenFiles.length} file(s)).`);
		} else if (result.status === 'simulated') {
			void vscode.window.showInformationMessage(`LakePilot staged ${draft.title} for deployment (${result.writtenFiles.length} file(s) written). Enable lakepilot.deployment.autoApply to run the Databricks CLI.`);
		} else {
			void vscode.window.showErrorMessage(`LakePilot apply failed for ${draft.title}. Review the deployment logs in the panel.`);
		}
	}
}

function isApplyMessage(message: unknown): message is { type: 'apply'; draftId: string } {
	const candidate = message as { type?: string; draftId?: unknown };
	return candidate?.type === 'apply' && typeof candidate.draftId === 'string';
}

function isReadyMessage(message: unknown): message is { type: 'ready' } {
	const candidate = message as { type?: string };
	return candidate?.type === 'ready';
}

function isOpenReportMessage(message: unknown): message is { type: 'open-report' } {
	const candidate = message as { type?: string };
	return candidate?.type === 'open-report';
}

function isDecisionMessage(message: unknown): message is DraftDecision & { type: 'decision' } {
	const candidate = message as Partial<DraftDecision> & { type?: string };
	return candidate?.type === 'decision' && typeof candidate.draftId === 'string' && typeof candidate.approved === 'boolean';
}

function getWebviewHtml(webview: vscode.Webview): string {
	const nonce = getNonce();
	return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<title>LakePilot Draft Review</title>
	<style>
		:root {
			--bg: #f7f3ec;
			--panel: #fffaf2;
			--ink: #18211f;
			--muted: #68736d;
			--line: #dfd5c7;
			--accent: #0f6f61;
			--accent-strong: #09594d;
			--warn: #9a5b00;
			--danger: #a13b35;
			--shadow: 0 18px 40px rgba(31, 38, 35, 0.12);
		}

		* { box-sizing: border-box; }

		body {
			margin: 0;
			font-family: "Aptos", "Segoe UI", sans-serif;
			color: var(--ink);
			background:
				linear-gradient(135deg, rgba(15, 111, 97, 0.12), transparent 34%),
				repeating-linear-gradient(90deg, rgba(24, 33, 31, 0.035) 0 1px, transparent 1px 22px),
				var(--bg);
		}

		button {
			font: inherit;
			border: 1px solid var(--line);
			border-radius: 6px;
			padding: 8px 12px;
			background: #fff;
			color: var(--ink);
			cursor: pointer;
		}

		button.primary {
			background: var(--accent);
			border-color: var(--accent);
			color: #fff;
		}

		button.primary:hover { background: var(--accent-strong); }
		button.danger { color: var(--danger); border-color: rgba(161, 59, 53, 0.35); }
		button:disabled { opacity: 0.55; cursor: default; }

		.shell {
			display: grid;
			grid-template-columns: minmax(280px, 0.35fr) minmax(420px, 0.65fr);
			gap: 18px;
			min-height: 100vh;
			padding: 18px;
		}

		.sidebar, .main {
			background: rgba(255, 250, 242, 0.92);
			border: 1px solid var(--line);
			border-radius: 8px;
			box-shadow: var(--shadow);
			overflow: hidden;
		}

		.header {
			padding: 18px;
			border-bottom: 1px solid var(--line);
			background: rgba(255, 255, 255, 0.55);
		}

		h1, h2, h3 { margin: 0; letter-spacing: 0; }
		h1 { font-size: 22px; }
		h2 { font-size: 17px; }
		h3 { font-size: 14px; }
		p { margin: 8px 0 0; color: var(--muted); line-height: 1.45; }

		.status-pill {
			display: inline-flex;
			align-items: center;
			gap: 6px;
			margin-top: 12px;
			padding: 5px 9px;
			border-radius: 999px;
			border: 1px solid var(--line);
			background: #fff;
			font-size: 12px;
			font-weight: 700;
			text-transform: uppercase;
			letter-spacing: 0;
		}

		.progress, .draft-list, .artifact-list { padding: 14px; }

		.step, .draft-item, .artifact-item {
			display: grid;
			grid-template-columns: 24px 1fr;
			gap: 10px;
			padding: 10px;
			border-radius: 7px;
			border: 1px solid transparent;
		}

		.step + .step, .draft-item + .draft-item, .artifact-item + .artifact-item { margin-top: 6px; }
		.draft-item { cursor: pointer; }
		.draft-item.active { border-color: rgba(15, 111, 97, 0.45); background: rgba(15, 111, 97, 0.08); }
		.step .icon, .draft-item .icon { font-weight: 800; color: var(--accent); }
		.step.waiting .icon { color: var(--warn); }
		.step.pending .icon { color: var(--muted); }
		.step.rejected .icon { color: var(--danger); }
		.detail { font-size: 12px; color: var(--muted); margin-top: 2px; }

		.content {
			padding: 18px;
			overflow: auto;
			max-height: calc(100vh - 36px);
		}

		.section {
			padding: 14px 0;
			border-top: 1px solid var(--line);
		}
		.section:first-child { border-top: 0; padding-top: 0; }

		table {
			width: 100%;
			border-collapse: collapse;
			margin-top: 10px;
			font-size: 12px;
			background: #fff;
		}
		th, td {
			border: 1px solid var(--line);
			padding: 8px;
			text-align: left;
			vertical-align: top;
		}
		th { background: #efe7da; font-weight: 700; }

		pre {
			white-space: pre-wrap;
			word-break: break-word;
			background: #15201d;
			color: #eef7f4;
			border-radius: 7px;
			padding: 12px;
			font-size: 12px;
			line-height: 1.5;
		}

		.grid {
			display: grid;
			grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
			gap: 10px;
		}

		.mini-card {
			border: 1px solid var(--line);
			border-radius: 7px;
			padding: 12px;
			background: #fff;
		}

		.actions {
			display: flex;
			gap: 10px;
			flex-wrap: wrap;
			padding: 14px;
			border: 1px solid rgba(15, 111, 97, 0.35);
			border-radius: 8px;
			background: rgba(15, 111, 97, 0.08);
			margin-bottom: 16px;
		}

		.empty {
			padding: 28px;
			text-align: center;
			color: var(--muted);
		}

		@media (max-width: 860px) {
			.shell { grid-template-columns: 1fr; padding: 10px; }
			.content { max-height: none; }
		}
	</style>
</head>
<body>
	<div class="shell">
		<aside class="sidebar">
			<div class="header">
				<h1>LakePilot</h1>
				<p>Clean-slate orchestration demo with approval-gated drafts.</p>
				<div id="status" class="status-pill">Idle</div>
			</div>
			<div class="progress" id="progress"></div>
			<div class="section" style="padding:14px;">
				<h2>Drafts</h2>
				<div class="draft-list" id="drafts" style="padding-left:0;padding-right:0;"></div>
			</div>
			<div class="section" style="padding:14px;">
				<h2>Artifacts</h2>
				<div class="artifact-list" id="artifacts" style="padding-left:0;padding-right:0;"></div>
			</div>
		</aside>
		<main class="main">
			<div class="content" id="content">
				<div class="empty">Run LakePilot orchestration to begin.</div>
			</div>
		</main>
	</div>

	<script nonce="${nonce}">
		const vscode = acquireVsCodeApi();
		let workflowState = vscode.getState();
		let selectedDraftId;
		if (workflowState) {
			render();
		}
		vscode.postMessage({ type: 'ready' });

		window.addEventListener('message', event => {
			const message = event.data;
			if (message.type === 'apply-started') {
				const apply = document.getElementById('apply');
				if (apply) {
					apply.disabled = true;
					apply.textContent = 'Deploying...';
				}
				return;
			}
			if (message.type === 'state' || message.type === 'approval-requested') {
				workflowState = message.state;
				vscode.setState(workflowState);
				if (message.draftId) {
					selectedDraftId = message.draftId;
				} else if (!selectedDraftId && workflowState.drafts?.length) {
					selectedDraftId = workflowState.drafts[workflowState.drafts.length - 1].draftId;
				}
				render();
			}
		});

		function render() {
			if (!workflowState) {
				return;
			}

			document.getElementById('status').textContent = workflowState.status;
			renderProgress();
			renderDraftList();
			renderArtifacts();
			renderContent();
		}

		function renderProgress() {
			const root = document.getElementById('progress');
			root.innerHTML = workflowState.steps.map(step => {
				const icon = step.status === 'completed' ? 'Done' : step.status === 'waiting' ? 'Wait' : step.status === 'running' ? 'Run' : step.status === 'rejected' ? 'Stop' : 'Open';
				return '<div class="step ' + escapeHtml(step.status) + '"><div class="icon">' + icon + '</div><div><strong>' + escapeHtml(step.label) + '</strong><div class="detail">' + escapeHtml(step.detail || step.status) + '</div></div></div>';
			}).join('');
		}

		function renderDraftList() {
			const root = document.getElementById('drafts');
			if (!workflowState.drafts?.length) {
				root.innerHTML = '<div class="detail">No approval drafts yet.</div>';
				return;
			}
			root.innerHTML = workflowState.drafts.map(draft => {
				const active = draft.draftId === selectedDraftId ? ' active' : '';
				return '<div class="draft-item' + active + '" data-draft-id="' + escapeHtml(draft.draftId) + '"><div class="icon">' + escapeHtml(statusLabel(draft.status)) + '</div><div><strong>' + escapeHtml(draft.title) + '</strong><div class="detail">' + escapeHtml(draft.draftType) + ' from ' + escapeHtml(draft.agentName) + '</div></div></div>';
			}).join('');
			for (const item of root.querySelectorAll('[data-draft-id]')) {
				item.addEventListener('click', () => {
					selectedDraftId = item.getAttribute('data-draft-id');
					render();
				});
			}
		}

		function renderArtifacts() {
			const root = document.getElementById('artifacts');
			if (!workflowState.artifacts?.length) {
				root.innerHTML = '<div class="detail">Artifacts will appear as agents run.</div>';
				return;
			}
			root.innerHTML = workflowState.artifacts.map(artifact => '<div class="artifact-item"><div class="icon">Out</div><div><strong>' + escapeHtml(artifact.name) + '</strong><div class="detail">' + escapeHtml(artifact.type) + ' by ' + escapeHtml(artifact.agentName) + '</div><div class="detail">' + escapeHtml(artifact.summary) + '</div></div></div>').join('');
		}

		function renderContent() {
			const root = document.getElementById('content');
			const draft = workflowState.drafts?.find(item => item.draftId === selectedDraftId);
			if (draft) {
				root.innerHTML = renderDraft(draft);
				const approve = document.getElementById('approve');
				const reject = document.getElementById('reject');
				const apply = document.getElementById('apply');
				if (approve) {
					approve.addEventListener('click', () => sendDecision(draft.draftId, true));
				}
				if (reject) {
					reject.addEventListener('click', () => sendDecision(draft.draftId, false));
				}
				if (apply) {
					apply.addEventListener('click', () => sendApply(draft.draftId));
				}
				return;
			}

			const previews = workflowState.artifacts.filter(artifact => artifact.type === 'csv-preview' && artifact.details);
			root.innerHTML = '<div class="section"><h2>Workflow Request</h2><p>' + escapeHtml(workflowState.request) + '</p></div>' + renderPreviewArtifacts(previews) + renderSummary();
			const openReportBtn = document.getElementById('open-report');
			if (openReportBtn) {
				openReportBtn.addEventListener('click', () => vscode.postMessage({ type: 'open-report' }));
			}
		}

		function renderDraft(draft) {
			let actions;
			if (draft.approvalRequired && draft.status === 'pending') {
				const editUI = draft.draftType === 'plan-review' ? renderPlanEditControls(draft.payload.plan) : '';
				actions = '<div class="actions" style="flex-direction:column;align-items:stretch;gap:10px;">' + editUI + '<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;"><button class="primary" id="approve">Approve Draft</button><button class="danger" id="reject">Reject Draft</button><span class="detail">Approval resumes the paused workflow.</span></div></div>';
			} else if (isDeployable(draft) && (draft.status === 'approved' || draft.status === 'applied')) {
				const label = draft.status === 'applied' ? 'Re-apply & Deploy' : 'Apply & Deploy';
				actions = '<div class="actions"><button class="primary" id="apply">' + label + '</button><span class="detail">Materializes assets to .lakepilot/deploy and runs the Databricks CLI when lakepilot.deployment.autoApply is enabled.</span></div>';
			} else {
				actions = '<div class="actions"><span class="detail">Draft status: ' + escapeHtml(draft.status) + '</span></div>';
			}

			return '<div class="section"><h2>' + escapeHtml(draft.title) + '</h2><p>' + escapeHtml(draft.draftType) + ' produced by ' + escapeHtml(draft.agentName) + '</p></div>' + actions + renderApplyResult(draft.applyResult) + renderDraftPayload(draft);
		}

		function renderPlanEditControls(plan) {
			const steps = (plan.steps || []).filter(step => step.capability !== 'master-plan');
			if (!steps.length) {
				return '';
			}
			const items = steps.map(step => '<label style="display:flex;gap:8px;align-items:flex-start;padding:6px 0;border-bottom:1px solid var(--vscode-editorWidget-border, #333);"><input type="checkbox" class="plan-step-toggle" data-step-id="' + escapeHtml(step.id) + '" checked><span><strong>' + escapeHtml(step.label) + '</strong><div class="detail">' + escapeHtml(step.reason) + '</div></span></label>').join('');
			return '<div class="mini-card"><h3>Edit Plan</h3><p class="detail">Uncheck any step to skip it before approving. Unchecked steps will not run.</p>' + items + '</div>';
		}

		function isDeployable(draft) {
			return ['deployment-review', 'semantic-model-review', 'external-connection-review', 'metadata-grid'].indexOf(draft.draftType) !== -1;
		}

		function sendApply(draftId) {
			vscode.postMessage({ type: 'apply', draftId });
		}

		function renderApplyResult(result) {
			if (!result) {
				return '';
			}
			const status = result.status === 'applied' ? 'Deployed to Databricks' : result.status === 'simulated' ? 'Staged (auto-apply off)' : 'Failed';
			return '<div class="section"><h3>Deployment Result: ' + escapeHtml(status) + '</h3><div class="detail">Output: ' + escapeHtml(result.outputFolder + '/' + result.target) + '</div><div class="detail">Completed: ' + escapeHtml(result.completedAt) + '</div><h3 style="margin-top:12px;">Files Written</h3>' + list(result.writtenFiles) + '<h3 style="margin-top:12px;">Commands</h3><pre>' + escapeHtml((result.commands || []).join('\n') || 'No commands executed (staged only).') + '</pre><h3 style="margin-top:12px;">Logs</h3>' + list(result.logs) + '</div>';
		}

		function renderDraftPayload(draft) {
			if (draft.draftType === 'plan-review') {
				return renderPlanReview(draft.payload);
			}
			if (draft.draftType === 'business-report-review') {
				return renderBusinessReportReview(draft.payload);
			}
			if (draft.draftType === 'external-connection-review') {
				return renderExternalConnectionReview(draft.payload);
			}
			if (draft.draftType === 'metadata-grid') {
				return renderMetadataGrid(draft.payload);
			}
			if (draft.draftType === 'deployment-review') {
				return renderDeploymentReview(draft.payload);
			}
			if (draft.draftType === 'semantic-model-review') {
				return renderSemanticModelReview(draft.payload);
			}
			if (draft.draftType === 'data-discovery-review') {
				return renderDataDiscoveryReview(draft.payload);
			}
			if (draft.draftType === 'validation-report') {
				return renderValidationReport(draft.payload);
			}
			if (draft.draftType === 'kpi-review') {
				return renderKpiReview(draft.payload);
			}
			if (draft.draftType === 'fix-proposal') {
				return renderFixProposal(draft.payload);
			}
			if (draft.draftType === 'report-review') {
				return renderReportReview(draft.payload);
			}
			if (draft.draftType === 'final-approval') {
				return renderFinalApproval(draft.payload);
			}
			return '<pre>' + escapeHtml(JSON.stringify(draft.payload, null, 2)) + '</pre>';
		}

		function renderPlanReview(payload) {
			const plan = payload.plan;
			const connectionCard = plan.connection ? '<div class="mini-card"><strong>SQL Connection</strong><p>' + escapeHtml(plan.connection.hostname + ' / ' + plan.connection.database) + '</p><div class="detail">User: ' + escapeHtml(plan.connection.username) + ' - password stored in VS Code Secret Storage, never exposed to the LLM.</div></div>' : '';
			return '<div class="section"><h3>Workspace</h3><div class="grid"><div class="mini-card"><strong>' + escapeHtml(plan.workspace.workspaceName) + '</strong><p>' + escapeHtml(plan.workspace.host) + '</p><div class="detail">Source: ' + escapeHtml(plan.workspace.source) + '</div></div>' + connectionCard + '</div></div><div class="section"><h3>Interpreted Intent</h3><p>' + escapeHtml(plan.intent.scenario) + '</p><h3 style="margin-top:12px;">Detected Data Sources</h3>' + list(plan.intent.dataSources) + '<h3 style="margin-top:12px;">Requested Outputs</h3>' + list(plan.intent.requestedOutputs) + '<h3 style="margin-top:12px;">Suggestions</h3>' + list(plan.intent.suggestedActions) + '</div><div class="section"><h3>Selected Agent Steps</h3>' + table(plan.steps, ['label', 'agentName', 'capability', 'reason', 'approvalDraftType']) + '</div><div class="section"><h3>Skipped Capabilities</h3>' + table(plan.skippedCapabilities, ['capability', 'reason']) + '</div><div class="section"><h3>Warnings</h3>' + list(plan.warnings) + '</div>';
		}

		function renderBusinessReportReview(payload) {
			return '<div class="section"><h3>Report Intent</h3><p>' + escapeHtml(payload.reportIntent) + '</p><h3 style="margin-top:12px;">Data Sources</h3>' + list(payload.dataSources) + '</div><div class="section"><h3>Detected Fields</h3>' + table(payload.detectedFields, ['name', 'type', 'businessMeaning']) + '</div><div class="section"><h3>Cleaning Operations</h3>' + list(payload.cleaningOperations) + '</div><div class="section"><h3>Business Questions</h3>' + list(payload.businessQuestions) + '</div><div class="section"><h3>Visuals</h3>' + table(payload.visuals, ['name', 'type', 'fields', 'businessQuestion']) + '</div><div class="section"><h3>Recommendations</h3>' + list(payload.recommendations) + '</div>';
		}

		function renderExternalConnectionReview(payload) {
			return '<div class="section"><h3>Connection</h3><div class="grid"><div class="mini-card"><strong>' + escapeHtml(payload.connectionName) + '</strong><p>' + escapeHtml(payload.sourceSystem) + '</p><div class="detail">Type: ' + escapeHtml(payload.connectionType) + '</div></div></div></div><div class="section"><h3>Required Secrets</h3>' + list(payload.requiredSecrets) + '</div><div class="section"><h3>Validation Steps</h3>' + list(payload.validationSteps) + '</div><div class="section"><h3>Usage Notes</h3>' + list(payload.usageNotes) + '</div>';
		}

		function renderMetadataGrid(payload) {
			return '<div class="section"><h3>Metadata Mappings</h3>' + table(payload.mappings, ['sourceTable', 'targetTable', 'primaryKey', 'loadType', 'incrementalStrategy', 'watermarkColumn', 'description']) + '</div><div class="section"><h3>Notes</h3>' + list(payload.notes) + '</div>';
		}

		function renderDeploymentReview(payload) {
			if (payload.workspacePath && payload.notebooks) {
				return '<div class="section"><h3>Workspace Folder</h3><p>' + escapeHtml(payload.workspacePath) + '</p></div><div class="section"><h3>Notebook Drafts</h3>' + table(payload.notebooks, ['name', 'language', 'purpose']) + '</div><div class="section"><h3>Parameters</h3>' + table(payload.parameters, ['name', 'description', 'required']) + '</div><div class="section"><h3>Manual Run Instructions</h3>' + list(payload.manualRunInstructions) + '</div><div class="section"><h3>Notebook Source</h3>' + payload.notebooks.map(notebook => '<h3>' + escapeHtml(notebook.name) + '</h3><pre>' + escapeHtml(notebook.source) + '</pre>').join('') + '</div>';
			}
			if (payload.jobJson) {
				return '<div class="section"><h3>Job Pipeline</h3><p>' + escapeHtml(payload.name) + '</p><div class="detail">Workspace path: ' + escapeHtml(payload.workspacePath) + '</div></div><div class="section"><h3>Tasks</h3>' + table(payload.tasks, ['taskKey', 'type', 'dependsOn', 'purpose']) + '</div><div class="section"><h3>Job JSON</h3><pre>' + escapeHtml(JSON.stringify(payload.jobJson, null, 2)) + '</pre></div><div class="section"><h3>Manual Run Instructions</h3>' + list(payload.manualRunInstructions) + '</div>';
			}
			return '<div class="section"><h3>Notebook Templates</h3>' + table(payload.notebooks, ['name', 'layer', 'language']) + '</div><div class="section"><h3>Delta Tables</h3>' + table(payload.deltaTables, ['name', 'layer', 'partitioning', 'purpose']) + '</div><div class="section"><h3>Job Definitions</h3>' + table(payload.jobDefinitions, ['name', 'tasks', 'schedule']) + '</div><div class="section"><h3>Workflow Definitions</h3>' + table(payload.workflowDefinitions, ['name', 'sequence', 'approvalGate']) + '</div><div class="section"><h3>Databricks Bundle Draft</h3><pre>' + escapeHtml(payload.bundleYaml) + '</pre></div><div class="section"><h3>Deployment Plan</h3>' + list(payload.deploymentPlan) + '</div>';
		}

		function renderSemanticModelReview(payload) {
			const conn = payload.dataConnection || {};
			const columnsView = (payload.semanticModel.tables || []).map(t => '<h3>' + escapeHtml(t.name) + '</h3>' + table(t.columns, ['name', 'dataType', 'businessMeaning'])).join('');
			return '<div class="section"><h3>Business Summary</h3><p>' + escapeHtml(payload.businessSummary || '') + '</p></div>' +
				'<div class="section"><h3>Databricks SQL Endpoint</h3><div class="grid"><div class="mini-card"><strong>' + escapeHtml((conn.connectivityMode || '') + ' via ' + (conn.connector || 'Databricks')) + '</strong><p>' + escapeHtml(conn.serverHostname || '') + '</p><div class="detail">HTTP path: ' + escapeHtml(conn.httpPath || '') + '</div><div class="detail">Table: ' + escapeHtml((conn.catalog || '') + '.' + (conn.schema || '') + '.' + (conn.table || '')) + '</div></div></div><h3 style="margin-top:12px;">SQL Endpoint Query</h3><pre>' + escapeHtml(conn.sqlEndpointQuery || '') + '</pre><h3 style="margin-top:12px;">Power Query (M)</h3><pre>' + escapeHtml(conn.powerQueryM || '') + '</pre><h3 style="margin-top:12px;">Connection Notes</h3>' + list(conn.notes) + '</div>' +
				'<div class="section"><h3>Format Priority</h3>' + list(payload.formatPriority) + '</div>' +
				'<div class="section"><h3>Tables &amp; Columns</h3>' + columnsView + '</div>' +
				'<div class="section"><h3>Measures</h3>' + table(payload.semanticModel.measures, ['name', 'expression', 'description']) + '</div>' +
				'<div class="section"><h3>TMDL</h3><pre>' + escapeHtml(payload.semanticModel.tmdl) + '</pre></div>' +
				'<div class="section"><h3>Visual Plan</h3>' + table(payload.visualPlan, ['name', 'type', 'fields', 'intent']) + '</div>' +
				'<div class="section"><h3>Report Pages</h3>' + table(payload.reportPages, ['name', 'businessQuestion', 'visuals']) + '</div>' +
				'<div class="section"><h3>Publishing Rules</h3>' + list(payload.publishingRules) + '</div>';
		}

		function renderFinalApproval(payload) {
			return '<div class="section"><h3>Structured JSON</h3><pre>' + escapeHtml(JSON.stringify(payload.summary.json, null, 2)) + '</pre></div><div class="section"><h3>Human Summary</h3>' + list(payload.summary.humanSummary) + '</div><div class="section"><h3>Approval Rules</h3>' + list(payload.approvalRules) + '</div>';
		}

		function renderDataDiscoveryReview(payload) {
			const catalog = (payload.catalog || []).map(t => '<h3>' + escapeHtml(t.schema + '.' + t.table) + ' (~' + escapeHtml(t.estimatedRows) + ' rows)</h3>' + table(t.columns, ['name', 'type', 'nullable'])).join('');
			return '<div class="section"><h3>Source</h3><p>' + escapeHtml(payload.sourceDescription) + '</p></div><div class="section"><h3>Discovered Tables</h3>' + catalog + '</div><div class="section"><h3>Relationships</h3>' + table(payload.relationships, ['from', 'to', 'type']) + '</div><div class="section"><h3>Data Quality Observations</h3>' + list(payload.qualityObservations) + '</div>';
		}

		function renderValidationReport(payload) {
			return '<div class="section"><h3>Overall Status: ' + escapeHtml(payload.overallStatus) + '</h3><div class="detail">' + escapeHtml(payload.failedCheckCount) + ' of ' + escapeHtml(payload.checks.length) + ' checks failed.</div></div><div class="section"><h3>Checks</h3>' + table(payload.checks, ['name', 'target', 'status', 'detail']) + '</div>';
		}

		function renderKpiReview(payload) {
			return '<div class="section"><h3>Business KPIs</h3>' + table(payload.kpis, ['name', 'category', 'expression', 'description']) + '</div><div class="section"><h3>Notes</h3>' + list(payload.notes) + '</div>';
		}

		function renderFixProposal(payload) {
			return '<div class="section"><h3>Failure Summary</h3><p>' + escapeHtml(payload.failureSummary) + '</p><h3 style="margin-top:12px;">Root Cause</h3><p>' + escapeHtml(payload.rootCause) + '</p></div><div class="section"><h3>Proposed Changes</h3>' + table(payload.proposedChanges, ['file', 'change']) + '</div><div class="section"><h3>Risk</h3><p>' + escapeHtml(payload.risk) + '</p></div><div class="section"><h3>Verification Plan</h3>' + list(payload.verificationPlan) + '</div>';
		}

		function renderReportReview(payload) {
			const pages = (payload.pages || []).map(page => '<h3>' + escapeHtml(page.name) + '</h3><p>' + escapeHtml(page.purpose) + '</p>' + table(page.visuals, ['name', 'type', 'fields', 'intent'])).join('');
			return '<div class="section"><h3>Report Pages (PBIR Visual Plan)</h3>' + pages + '</div><div class="section"><h3>PBIR Notes</h3>' + list(payload.pbirNotes) + '</div><div class="section"><h3>Navigation</h3>' + list(payload.navigationNotes) + '</div>';
		}

		function renderPreviewArtifacts(previews) {
			if (!previews.length) {
				return '';
			}
			return '<div class="section"><h2>Synthetic Data Previews</h2><div class="grid">' + previews.map(artifact => '<div class="mini-card"><h3>' + escapeHtml(artifact.details.tableName) + '</h3><p>' + escapeHtml(artifact.summary) + '</p><pre>' + escapeHtml(artifact.details.csvPreview) + '</pre></div>').join('') + '</div></div>';
		}

		function renderSummary() {
			if (!workflowState.finalSummary) {
				return '';
			}
			const reportBtn = workflowState.reportPath ? '<div class="actions"><button class="primary" id="open-report">Open Local Report</button><span class="detail">' + escapeHtml(workflowState.reportPath) + '</span></div>' : '';
			return '<div class="section"><h2>Final Summary</h2>' + reportBtn + '<pre>' + escapeHtml(JSON.stringify(workflowState.finalSummary.json, null, 2)) + '</pre>' + list(workflowState.finalSummary.humanSummary) + '</div>';
		}

		function sendDecision(draftId, approved) {
			let reason = '';
			let editedPlan;
			if (!approved) {
				reason = prompt('Why reject this draft?', 'Needs revision before continuing.') || 'Draft rejected.';
			} else {
				const unchecked = Array.from(document.querySelectorAll('.plan-step-toggle')).filter(el => !el.checked).map(el => el.getAttribute('data-step-id'));
				if (unchecked.length) {
					editedPlan = { excludedStepIds: unchecked };
				}
			}
			vscode.postMessage({ type: 'decision', draftId, approved, reason, editedPlan });
		}

		function table(rows, columns) {
			if (!rows?.length) {
				return '<div class="detail">No rows.</div>';
			}
			return '<table><thead><tr>' + columns.map(column => '<th>' + escapeHtml(column) + '</th>').join('') + '</tr></thead><tbody>' + rows.map(row => '<tr>' + columns.map(column => '<td>' + escapeHtml(formatValue(row[column])) + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
		}

		function list(items) {
			return '<ul>' + (items || []).map(item => '<li>' + escapeHtml(formatValue(item)) + '</li>').join('') + '</ul>';
		}

		function statusLabel(status) {
			if (status === 'approved') { return 'OK'; }
			if (status === 'rejected') { return 'No'; }
			return 'Ask';
		}

		function formatValue(value) {
			if (Array.isArray(value)) {
				return value.join(', ');
			}
			if (value && typeof value === 'object') {
				return JSON.stringify(value);
			}
			return value ?? '';
		}

		function escapeHtml(value) {
			return String(value ?? '')
				.replaceAll('&', '&amp;')
				.replaceAll('<', '&lt;')
				.replaceAll('>', '&gt;')
				.replaceAll('"', '&quot;')
				.replaceAll("'", '&#039;');
		}
	</script>
</body>
</html>`;
}

function getNonce() {
	let text = '';
	const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
	for (let index = 0; index < 32; index++) {
		text += possible.charAt(Math.floor(Math.random() * possible.length));
	}
	return text;
}
