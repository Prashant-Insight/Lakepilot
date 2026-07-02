import * as assert from 'assert';
import * as vscode from 'vscode';
import { DatabricksWorkspaceConnection, Draft, DraftDecision, DraftType, OrchestrationSink, WorkflowState } from '../domain';
import { OrchestrationEngine } from '../orchestrationEngine';

const workspace: DatabricksWorkspaceConnection = {
	workspaceId: 'test-workspace',
	workspaceName: 'Test Databricks Workspace',
	host: 'https://adb-test.azuredatabricks.net',
	source: 'test',
	selectedAt: '2026-06-29T00:00:00.000Z',
};

const reportPrompt = 'I need a clean report on my JSON data present in GitHub. Generate a Databricks notebook to ingest and clean it, and prepare a Power BI semantic model and visual plan.';

suite('Extension Test Suite', () => {
	vscode.window.showInformationMessage('Start all tests.');

	test('plans only the agents needed for a GitHub JSON report request', async () => {
		const sink = new AutoApprovalSink();
		const engine = new OrchestrationEngine(reportPrompt, workspace, 'work');

		const state = await engine.run(sink);

		assert.strictEqual(state.status, 'completed');
		assert.deepStrictEqual(sink.approvalTypes, ['plan-review', 'business-report-review', 'deployment-review', 'semantic-model-review', 'external-connection-review']);
		assert.ok(state.plan?.intent.capabilities.includes('databricks-assets'));
		assert.ok(state.plan?.intent.capabilities.includes('powerbi-assets'));
		assert.ok(state.plan?.intent.capabilities.includes('external-connection'));
		assert.strictEqual(state.plan?.intent.capabilities.includes('metadata'), false);
		assert.strictEqual(state.plan?.intent.capabilities.includes('synthetic-data'), false);
		assert.ok(state.artifacts.some(artifact => artifact.type === 'notebook-review'));
		assert.ok(state.artifacts.some(artifact => artifact.type === 'semantic-model-review'));
		assert.deepStrictEqual(state.finalSummary?.json.pendingApproval, []);
	});

	test('plan mode stops after adaptive plan approval', async () => {
		const sink = new AutoApprovalSink();
		const engine = new OrchestrationEngine('Create a Databricks job pipeline for a CSV ingestion workflow.', workspace, 'plan');

		const state = await engine.run(sink);

		assert.strictEqual(state.status, 'completed');
		assert.deepStrictEqual(sink.approvalTypes, ['plan-review']);
		assert.ok(state.plan?.intent.capabilities.includes('databricks-assets'));
		assert.ok(state.steps.some(step => step.status === 'skipped'));
	});

	test('stops the workflow when the adaptive plan is rejected', async () => {
		const sink = new AutoApprovalSink('plan-review');
		const engine = new OrchestrationEngine(reportPrompt, workspace, 'work');

		const state = await engine.run(sink);

		assert.strictEqual(state.status, 'rejected');
		assert.deepStrictEqual(sink.approvalTypes, ['plan-review']);
		assert.ok(state.warnings.some(warning => warning.includes('Rejected plan-review for test.')));
		assert.strictEqual(state.drafts.find(draft => draft.draftType === 'plan-review')?.status, 'rejected');
		assert.strictEqual(state.drafts.some(draft => draft.draftType === 'deployment-review'), false);
	});

	test('discovers, validates, self-heals, generates KPIs, and builds a Power BI report for a SQL medallion request', async () => {
		const sink = new AutoApprovalSink();
		const flagshipPrompt = 'Connect to my SQL database, analyze the data, build a medallion architecture pipeline with duplicate records requiring cleanup, create curated business KPIs, and generate a Power BI report.';
		const engine = new OrchestrationEngine(flagshipPrompt, workspace, 'work');

		const state = await engine.run(sink);

		assert.strictEqual(state.status, 'completed');
		assert.ok(state.plan?.intent.capabilities.includes('data-discovery'));
		assert.ok(state.plan?.intent.capabilities.includes('validation'));
		assert.ok(state.plan?.intent.capabilities.includes('kpi'));
		assert.ok(state.plan?.intent.capabilities.includes('powerbi-assets'));

		const types = sink.approvalTypes;
		const indexOf = (type: DraftType) => types.indexOf(type);
		assert.ok(indexOf('data-discovery-review') >= 0, 'expected a data-discovery-review draft');
		assert.ok(indexOf('validation-report') >= 0, 'expected a validation-report draft');
		assert.ok(indexOf('fix-proposal') >= 0, 'expected a fix-proposal draft because the prompt forces a validation failure');
		assert.ok(indexOf('kpi-review') >= 0, 'expected a kpi-review draft');
		assert.ok(indexOf('semantic-model-review') >= 0, 'expected a semantic-model-review draft');
		assert.ok(indexOf('report-review') >= 0, 'expected a report-review draft');

		assert.ok(indexOf('data-discovery-review') < indexOf('metadata-grid'), 'data discovery should run before metadata mapping');
		assert.ok(indexOf('validation-report') < indexOf('fix-proposal'), 'self-healing should follow a failed validation');
		assert.ok(indexOf('kpi-review') < indexOf('semantic-model-review'), 'KPIs should be generated before the semantic model');
		assert.ok(indexOf('semantic-model-review') < indexOf('report-review'), 'the Power BI report should be built after the semantic model');

		assert.ok(state.artifacts.some(artifact => artifact.type === 'fix-proposal'));
		assert.ok(state.artifacts.some(artifact => artifact.type === 'kpi-review'));
		assert.ok(state.steps.some(step => step.id === 'self-healing' && step.status === 'completed'));
	});

	test('editing the plan before approval removes the excluded capability', async () => {
		const sink = new PlanEditSink('metadata');
		const engine = new OrchestrationEngine('Generate metadata mappings with primary keys and watermark columns, plus a Databricks notebook to clean CSV data.', workspace, 'work');

		const state = await engine.run(sink);

		assert.strictEqual(state.status, 'completed');
		assert.strictEqual(state.drafts.some(draft => draft.draftType === 'metadata-grid'), false);
		assert.strictEqual(state.steps.find(step => step.id === 'metadata')?.status, 'skipped');
		assert.ok(state.warnings.some(warning => warning.includes('Plan edited before approval')));
	});
});

class AutoApprovalSink implements OrchestrationSink {
	readonly approvalTypes: DraftType[] = [];

	constructor(private readonly rejectDraftType?: DraftType) {}

	async onStateChanged(_state: WorkflowState): Promise<void> {
		return;
	}

	async requestApproval(draft: Draft): Promise<DraftDecision> {
		this.approvalTypes.push(draft.draftType);
		if (draft.draftType === this.rejectDraftType) {
			return { draftId: draft.draftId, approved: false, reason: `Rejected ${draft.draftType} for test.` };
		}
		return { draftId: draft.draftId, approved: true };
	}
}

class PlanEditSink implements OrchestrationSink {
	constructor(private readonly excludeCapability: string) {}

	async onStateChanged(_state: WorkflowState): Promise<void> {
		return;
	}

	async requestApproval(draft: Draft): Promise<DraftDecision> {
		if (draft.draftType === 'plan-review') {
			return { draftId: draft.draftId, approved: true, editedPlan: { excludedStepIds: [this.excludeCapability] } };
		}
		return { draftId: draft.draftId, approved: true };
	}
}
