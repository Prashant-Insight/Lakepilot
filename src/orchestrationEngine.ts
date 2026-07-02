import { randomUUID } from 'crypto';
import {
	AdaptiveDatabricksAgent,
	AdaptiveMetadataAgent,
	AdaptivePowerBIAgent,
	AdaptiveSyntheticDataAgent,
	BusinessUnderstandingAgent,
	ExternalConnectionAgent,
	IntentPlannerAgent,
	JobPipelineAgent,
	PowerBIBuildContext,
} from './adaptiveAgents';
import { DataDiscoveryAgent, KPIAgent, ReportBuilderAgent, SelfHealingAgent, ValidationAgent } from './dataEngineeringAgents';
import {
	AdaptivePlan,
	AgentCapability,
	Artifact,
	BusinessReportDraftPayload,
	DatabricksWorkspaceConnection,
	DataDiscoveryPayload,
	Draft,
	DraftDecision,
	DraftType,
	FinalSummary,
	KPIDefinition,
	KPIReviewPayload,
	OrchestrationMode,
	OrchestrationSink,
	PowerBIDraftPayload,
	SqlConnectionSummary,
	StepStatus,
	ValidationReportPayload,
	WorkflowState,
	WorkflowStep,
} from './domain';

export const defaultAdaptiveRequest = 'Describe the data engineering or reporting task you want LakePilot to plan. For example: create a clean report from JSON or CSV data, draft a Databricks notebook, build a job pipeline, prepare a connection, or create a Power BI semantic model.';
export const defaultSalesAnalyticsRequest = defaultAdaptiveRequest;

const capabilityApproval: Partial<Record<AgentCapability, DraftType>> = {
	'business-understanding': 'business-report-review',
	metadata: 'metadata-grid',
	'databricks-assets': 'deployment-review',
	'powerbi-assets': 'semantic-model-review',
	'external-connection': 'external-connection-review',
	'data-discovery': 'data-discovery-review',
	validation: 'validation-report',
	kpi: 'kpi-review',
};

class WorkflowRejectedError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'WorkflowRejectedError';
	}
}

export class OrchestrationEngine {
	private state: WorkflowState;
	private plan: AdaptivePlan | undefined;
	private businessReport: BusinessReportDraftPayload | undefined;
	private discovery: DataDiscoveryPayload | undefined;
	private validationReport: ValidationReportPayload | undefined;
	private kpis: KPIDefinition[] = [];
	private readonly cleanTable = { catalog: 'main', schema: 'lakepilot_demo', table: 'clean_report_source' };
	private readonly planner = new IntentPlannerAgent();
	private readonly businessAgent = new BusinessUnderstandingAgent();
	private readonly externalConnectionAgent = new ExternalConnectionAgent();
	private readonly syntheticAgent = new AdaptiveSyntheticDataAgent();
	private readonly metadataAgent = new AdaptiveMetadataAgent();
	private readonly databricksAgent = new AdaptiveDatabricksAgent();
	private readonly jobPipelineAgent = new JobPipelineAgent();
	private readonly powerBIAgent = new AdaptivePowerBIAgent();
	private readonly dataDiscoveryAgent = new DataDiscoveryAgent();
	private readonly validationAgent = new ValidationAgent();
	private readonly selfHealingAgent = new SelfHealingAgent();
	private readonly kpiAgent = new KPIAgent();
	private readonly reportBuilderAgent = new ReportBuilderAgent();

	constructor(
		private readonly request: string,
		private readonly workspace: DatabricksWorkspaceConnection,
		private readonly mode: OrchestrationMode = 'work',
		private readonly connection?: SqlConnectionSummary
	) {
		this.state = createInitialState(request, workspace, mode, connection);
	}

	async run(sink: OrchestrationSink): Promise<WorkflowState> {
		await this.emit(sink);

		try {
			await this.planWorkflow(sink);
			if (!this.plan) {
				throw new Error('Planner did not produce an adaptive plan.');
			}

			if (this.mode === 'work') {
				for (const capability of this.plan.intent.capabilities) {
					await this.executeCapability(capability, sink);
				}
			} else {
				this.skipUnexecutedPlanSteps();
			}

			this.state.status = 'completed';
			this.state.currentAgent = undefined;
			this.state.currentDraftId = undefined;
			this.state.finalSummary = this.buildFinalSummary();
			this.complete(this.mode === 'plan' ? 'Adaptive plan completed' : 'Adaptive workflow completed');
			this.touch();
			await this.emit(sink);
		} catch (error) {
			if (error instanceof WorkflowRejectedError) {
				this.state.status = 'rejected';
			} else {
				this.state.status = 'failed';
				this.state.warnings.push(error instanceof Error ? error.message : String(error));
			}
			this.touch();
			await this.emit(sink);
		}

		return this.state;
	}

	private async planWorkflow(sink: OrchestrationSink) {
		this.state.status = 'running';
		this.state.currentAgent = this.planner.name;
		this.updateStep('connect-workspace', 'completed', `Selected ${this.workspace.workspaceName}.`);
		this.updateStep('plan-review', 'running', 'Interpreting request and selecting only the needed agents.');
		await this.emit(sink);

		const plan = this.planner.createPlan(this.request, this.workspace, this.mode, this.connection);
		this.plan = plan;
		this.state.plan = plan;
		this.state.intent = plan.intent;
		this.state.steps = createStepsForPlan(plan);
		this.addArtifacts([{
			id: randomUUID(),
			name: 'adaptive-plan.json',
			type: 'plan-review',
			agentName: this.planner.name,
			summary: `${plan.steps.length - 1} agent steps selected; ${plan.skippedCapabilities.length} capabilities skipped.`,
			details: plan,
		}]);

		const planDraft = this.planner.createDraft(plan);
		this.addDraft(planDraft, 'plan-review');
		await this.requireApproval(planDraft, 'plan-review', sink);
	}

	private async executeCapability(capability: AgentCapability, sink: OrchestrationSink) {
		if (!this.plan) {
			throw new Error('Cannot execute capability before planning.');
		}

		switch (capability) {
			case 'business-understanding': {
				const result = await this.runAgentStep(capability, this.businessAgent.name, () => this.businessAgent.execute(this.plan!));
				this.businessReport = result.draft?.payload as BusinessReportDraftPayload | undefined;
				await this.approveIfNeeded(result.draft, capability, sink);
				break;
			}
			case 'external-connection': {
				const result = await this.runAgentStep(capability, this.externalConnectionAgent.name, () => this.externalConnectionAgent.execute(this.plan!));
				await this.approveIfNeeded(result.draft, capability, sink);
				break;
			}
			case 'data-discovery': {
				const result = await this.runAgentStep(capability, this.dataDiscoveryAgent.name, () => this.dataDiscoveryAgent.execute(this.plan!, { connection: this.plan!.connection, cleanTable: this.cleanTable }));
				this.discovery = result.draft?.payload as DataDiscoveryPayload | undefined;
				await this.approveIfNeeded(result.draft, capability, sink);
				break;
			}
			case 'synthetic-data': {
				await this.runAgentStep(capability, this.syntheticAgent.name, () => this.syntheticAgent.execute(this.plan!));
				break;
			}
			case 'metadata': {
				const result = await this.runAgentStep(capability, this.metadataAgent.name, () => this.metadataAgent.execute(this.plan!));
				await this.approveIfNeeded(result.draft, capability, sink);
				break;
			}
			case 'databricks-assets': {
				const notebookResult = await this.runAgentStep(capability, this.databricksAgent.name, () => this.databricksAgent.execute(this.plan!));
				await this.approveIfNeeded(notebookResult.draft, capability, sink);
				if (/job|pipeline|workflow|schedule|task/i.test(this.plan.intent.rawPrompt)) {
					const jobResult = await this.runAgentStep(capability, this.jobPipelineAgent.name, () => this.jobPipelineAgent.execute(this.plan!));
					await this.approveIfNeeded(jobResult.draft, capability, sink);
				}
				break;
			}
			case 'validation': {
				const result = await this.runAgentStep(capability, this.validationAgent.name, () => this.validationAgent.execute(this.plan!, this.discovery));
				this.validationReport = result.draft?.payload as ValidationReportPayload | undefined;
				await this.approveIfNeeded(result.draft, capability, sink);
				if (this.validationReport?.overallStatus === 'failed') {
					await this.runSelfHealing(sink);
				}
				break;
			}
			case 'kpi': {
				const result = await this.runAgentStep(capability, this.kpiAgent.name, () => this.kpiAgent.execute(this.plan!, this.businessReport, this.discovery));
				this.kpis = (result.draft?.payload as KPIReviewPayload | undefined)?.kpis ?? [];
				await this.approveIfNeeded(result.draft, capability, sink);
				break;
			}
			case 'powerbi-assets': {
				const powerBIContext: PowerBIBuildContext = {
					businessReport: this.businessReport,
					cleanTable: this.cleanTable,
					workspaceHost: this.workspace.host,
				};
				const result = await this.runAgentStep(capability, this.powerBIAgent.name, () => this.powerBIAgent.execute(this.plan!, powerBIContext));
				await this.approveIfNeeded(result.draft, capability, sink);

				const semanticPayload = result.draft?.payload as PowerBIDraftPayload | undefined;
				if (semanticPayload && this.plan.intent.capabilities.includes('kpi')) {
					this.ensureStep('report-review', 'Power BI Report (PBIR Visual Plan)', 'Generate the Power BI report pages after the semantic model and KPIs are approved.');
					const reportResult = await this.runAgentStep('report-review', this.reportBuilderAgent.name, () => this.reportBuilderAgent.execute(this.plan!, semanticPayload.semanticModel.tables[0]?.columns ?? [], this.kpis));
					if (reportResult.draft) {
						this.addDraft(reportResult.draft, 'report-review');
						await this.requireApproval(reportResult.draft, 'report-review', sink);
					}
				}
				break;
			}
		}
	}

	private async runSelfHealing(sink: OrchestrationSink) {
		if (!this.plan || !this.validationReport) {
			return;
		}

		this.ensureStep('self-healing', 'Self-Healing Root Cause & Repair', 'Analyze validation failures and draft a repair proposal.');
		this.state.status = 'running';
		this.state.currentAgent = this.selfHealingAgent.name;
		this.updateStep('self-healing', 'running', 'Analyzing validation failures and drafting a repair proposal.');
		await this.emit(sink);

		const result = await this.selfHealingAgent.execute(this.plan, this.validationReport);
		this.addArtifacts(result.artifacts);
		this.complete(result.completedLabel);
		if (result.draft) {
			this.addDraft(result.draft, 'self-healing');
			await this.requireApproval(result.draft, 'self-healing', sink);
			this.updateStep('self-healing', 'completed', 'Repair approved; pipeline re-executed and validation checks re-run (simulated).');
			this.complete('Re-executed the pipeline after the approved fix; validation checks now pass (simulated).');
		}
	}

	private async runAgentStep<TPayload>(stepId: string, agentName: string, action: () => Promise<{ artifacts: Artifact[]; draft?: Draft<TPayload>; completedLabel: string }>) {
		this.state.status = 'running';
		this.state.currentAgent = agentName;
		this.updateStep(stepId, 'running', `${agentName} is preparing request-specific output.`);
		const result = await action();
		this.addArtifacts(result.artifacts);
		this.complete(result.completedLabel);
		if (!result.draft) {
			this.updateStep(stepId, 'completed', result.completedLabel);
		}
		return result;
	}

	private async approveIfNeeded<TPayload>(draft: Draft<TPayload> | undefined, capability: AgentCapability, sink: OrchestrationSink) {
		if (!draft) {
			return;
		}

		const expectedDraftType = capabilityApproval[capability];
		if (expectedDraftType && draft.draftType !== expectedDraftType) {
			throw new Error(`Approval rule violation: ${capability} expected ${expectedDraftType} but got ${draft.draftType}.`);
		}

		this.addDraft(draft, capability);
		await this.requireApproval(draft, capability, sink);
	}

	private addDraft<TPayload>(draft: Draft<TPayload>, stepId: string) {
		if (draft.approvalRequired) {
			this.state.pendingApproval = this.unique([...this.state.pendingApproval, draft.title]);
		}
		this.state.drafts.push(draft as Draft);
		this.state.currentDraftId = draft.draftId;
		this.updateStep(stepId, draft.approvalRequired ? 'waiting' : 'completed', draft.approvalRequired ? `Waiting for ${draft.draftType} approval.` : `${draft.draftType} generated.`);
		this.touch();
	}

	private async requireApproval<TPayload>(draft: Draft<TPayload>, stepId: string, sink: OrchestrationSink): Promise<DraftDecision> {
		this.state.status = 'waiting-for-approval';
		this.touch();
		await this.emit(sink);

		const decision = await sink.requestApproval(draft as Draft, this.state);
		const stateDraft = this.state.drafts.find(item => item.draftId === draft.draftId);
		if (!stateDraft || decision.draftId !== draft.draftId) {
			throw new Error(`Approval signal did not match ${draft.title}.`);
		}

		if (!decision.approved) {
			stateDraft.status = 'rejected';
			this.updateStep(stepId, 'rejected', decision.reason ?? `${draft.title} was rejected.`);
			this.state.pendingApproval = this.state.pendingApproval.filter(item => item !== draft.title);
			this.state.currentDraftId = undefined;
			this.state.warnings.push(decision.reason ?? `${draft.title} was rejected by the reviewer.`);
			throw new WorkflowRejectedError(`${draft.title} rejected.`);
		}

		stateDraft.status = 'approved';
		if (stepId === 'plan-review' && decision.editedPlan?.excludedStepIds?.length) {
			this.applyPlanEdit(decision.editedPlan.excludedStepIds);
		}
		this.state.status = 'running';
		this.state.currentDraftId = undefined;
		this.state.pendingApproval = this.state.pendingApproval.filter(item => item !== draft.title);
		this.complete(`${draft.title} approved`);
		this.updateStep(stepId, 'completed', `${draft.draftType} approved. Workflow resumed.`);
		this.touch();
		await this.emit(sink);
		return decision;
	}

	private applyPlanEdit(excludedStepIds: string[]) {
		if (!this.plan) {
			return;
		}

		const excluded = new Set(excludedStepIds);
		const before = this.plan.intent.capabilities.length;
		this.plan.intent.capabilities = this.plan.intent.capabilities.filter(capability => !excluded.has(capability));
		for (const id of excluded) {
			this.updateStep(id, 'skipped', 'Removed from the plan by user edit before approval.');
		}
		this.state.warnings.push(`Plan edited before approval: removed ${excluded.size} of ${before} agent step(s) (${Array.from(excluded).join(', ')}).`);
	}

	private ensureStep(id: string, label: string, detail?: string) {
		if (!this.state.steps.find(step => step.id === id)) {
			this.state.steps.push({ id, label, status: 'pending', detail });
			this.touch();
		}
	}

	private skipUnexecutedPlanSteps() {
		if (!this.plan) {
			return;
		}

		for (const step of this.plan.steps) {
			if (step.capability !== 'master-plan' && this.state.steps.find(item => item.id === step.id)?.status === 'pending') {
				this.updateStep(step.id, 'skipped', 'Plan mode only: work was not executed.');
			}
		}
	}

	private buildFinalSummary(): FinalSummary {
		return {
			json: {
				completed: this.state.completed,
				pendingApproval: this.state.pendingApproval,
				artifacts: this.state.artifacts,
				warnings: this.state.warnings,
			},
			humanSummary: [
				`Selected Databricks workspace: ${this.workspace.workspaceName} (${this.workspace.host}).`,
				this.connection ? `Connected to SQL source ${this.connection.hostname}/${this.connection.database} securely; the password never entered workflow state or LLM context.` : undefined,
				this.plan ? `Interpreted intent: ${this.plan.intent.scenario}.` : 'No plan was produced.',
				this.plan ? `Executed mode: ${this.plan.mode}. Selected capabilities: ${this.plan.intent.capabilities.join(', ')}.` : 'No capabilities were selected.',
				this.discovery ? `Data discovery found ${this.discovery.catalog.length} tables and ${this.discovery.relationships.length} relationships.` : undefined,
				this.validationReport ? `Validation ${this.validationReport.overallStatus}: ${this.validationReport.checks.length - this.validationReport.failedCheckCount}/${this.validationReport.checks.length} checks passed.` : undefined,
				this.validationReport?.overallStatus === 'failed' ? 'Self-healing analyzed the failure, proposed a repair, and the approved fix was re-validated (simulated).' : undefined,
				this.kpis.length ? `Generated ${this.kpis.length} business KPIs: ${this.kpis.map(kpi => kpi.name).join(', ')}.` : undefined,
				'Specialist agents were invoked only when selected by the adaptive plan.',
				'No Databricks resources, folders, notebooks, jobs, connections, metadata stores, or Power BI artifacts were mutated automatically.',
				'Manual next steps: review approved drafts, create workspace folders/notebooks/jobs with Databricks tooling, and publish reports only after explicit approval.',
			].filter((line): line is string => Boolean(line)),
		};
	}

	private addArtifacts(artifacts: Artifact[]) {
		this.state.artifacts.push(...artifacts);
		this.touch();
	}

	private complete(label: string) {
		this.state.completed = this.unique([...this.state.completed, label]);
		this.touch();
	}

	private updateStep(id: string, status: StepStatus, detail?: string) {
		this.state.steps = this.state.steps.map(step => step.id === id ? { ...step, status, detail } : step);
		this.touch();
	}

	private unique(values: string[]) {
		return Array.from(new Set(values));
	}

	private touch() {
		this.state.updatedAt = new Date().toISOString();
	}

	private async emit(sink: OrchestrationSink) {
		await sink.onStateChanged(this.state);
	}
}

function createInitialState(request: string, workspace: DatabricksWorkspaceConnection, mode: OrchestrationMode, connection?: SqlConnectionSummary): WorkflowState {
	const timestamp = new Date().toISOString();
	const completed = [`Databricks workspace selected: ${workspace.workspaceName}`];
	if (connection) {
		completed.push(`SQL connection to ${connection.hostname}/${connection.database} collected securely via UI (secrets never exposed to the LLM).`);
	}
	return {
		workflowId: randomUUID(),
		request,
		mode,
		workspace,
		status: 'idle',
		createdAt: timestamp,
		updatedAt: timestamp,
		steps: [
			{ id: 'connect-workspace', label: 'Databricks Workspace Selected', status: 'completed', detail: workspace.workspaceName },
			{ id: 'plan-review', label: 'Adaptive Plan Review', status: 'pending' },
		],
		drafts: [],
		artifacts: [],
		completed,
		pendingApproval: [],
		warnings: [],
	};
}

function createStepsForPlan(plan: AdaptivePlan): WorkflowStep[] {
	return [
		{ id: 'connect-workspace', label: 'Databricks Workspace Selected', status: 'completed', detail: `${plan.workspace.workspaceName} (${plan.workspace.host})` },
		...plan.steps.map(step => ({ id: step.id, label: step.label, status: 'pending' as const, detail: step.reason })),
	];
}
