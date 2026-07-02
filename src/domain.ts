export type DraftType = 'plan-review' | 'metadata-grid' | 'deployment-review' | 'semantic-model-review' | 'business-report-review' | 'external-connection-review' | 'final-approval' | 'data-discovery-review' | 'validation-report' | 'kpi-review' | 'fix-proposal' | 'report-review';

export type DraftStatus = 'pending' | 'approved' | 'rejected' | 'applied';

export type WorkflowStatus = 'idle' | 'running' | 'waiting-for-approval' | 'completed' | 'rejected' | 'failed';

export type StepStatus = 'pending' | 'running' | 'completed' | 'waiting' | 'rejected' | 'skipped';

export type OrchestrationMode = 'plan' | 'work';

export type WorkspaceConnectionSource = 'databricks-extension' | 'databricks-cli' | 'environment' | 'manual' | 'test';

export type AgentCapability = 'synthetic-data' | 'metadata' | 'databricks-assets' | 'powerbi-assets' | 'business-understanding' | 'external-connection' | 'data-discovery' | 'validation' | 'kpi';

export interface SqlConnectionSummary {
	connectionId: string;
	hostname: string;
	database: string;
	username: string;
	/** Reference key into VS Code SecretStorage. The password itself never enters workflow state or LLM context. */
	secretRef: string;
	validated: boolean;
	collectedAt: string;
}

export interface DatabricksWorkspaceConnection {
	workspaceId: string;
	workspaceName: string;
	host: string;
	source: WorkspaceConnectionSource;
	profileName?: string;
	selectedAt: string;
}

export interface UserIntent {
	rawPrompt: string;
	scenario: string;
	dataSources: string[];
	requestedOutputs: string[];
	suggestedActions: string[];
	capabilities: AgentCapability[];
}

export interface AdaptivePlanStep {
	id: string;
	label: string;
	agentName: string;
	capability: AgentCapability | 'master-plan' | 'workspace';
	reason: string;
	approvalDraftType?: DraftType;
}

export interface AdaptivePlan {
	planId: string;
	mode: OrchestrationMode;
	workspace: DatabricksWorkspaceConnection;
	connection?: SqlConnectionSummary;
	intent: UserIntent;
	steps: AdaptivePlanStep[];
	skippedCapabilities: Array<{
		capability: AgentCapability;
		reason: string;
	}>;
	warnings: string[];
}

export interface WorkflowStep {
	id: string;
	label: string;
	status: StepStatus;
	detail?: string;
}

export interface Draft<TPayload = unknown> {
	draftId: string;
	draftType: DraftType;
	approvalRequired: boolean;
	title: string;
	agentName: string;
	status: DraftStatus;
	createdAt: string;
	payload: TPayload;
	applyResult?: ApplyResult;
}

export interface ApplyResult {
	status: 'applied' | 'simulated' | 'failed';
	target: string;
	outputFolder: string;
	writtenFiles: string[];
	commands: string[];
	logs: string[];
	completedAt: string;
}

export interface Artifact {
	id: string;
	name: string;
	type: string;
	agentName: string;
	summary: string;
	details?: unknown;
}

export interface FinalSummary {
	json: {
		completed: string[];
		pendingApproval: string[];
		artifacts: Artifact[];
		warnings: string[];
	};
	humanSummary: string[];
}

export interface WorkflowState {
	workflowId: string;
	request: string;
	mode?: OrchestrationMode;
	workspace?: DatabricksWorkspaceConnection;
	intent?: UserIntent;
	plan?: AdaptivePlan;
	status: WorkflowStatus;
	createdAt: string;
	updatedAt: string;
	currentAgent?: string;
	currentDraftId?: string;
	steps: WorkflowStep[];
	drafts: Draft[];
	artifacts: Artifact[];
	completed: string[];
	pendingApproval: string[];
	warnings: string[];
	finalSummary?: FinalSummary;
	/** Absolute path to the locally written LakePilot run report (Markdown), set once the report is generated. */
	reportPath?: string;
}

export interface DraftDecision {
	draftId: string;
	approved: boolean;
	reason?: string;
	/** Optional plan edits applied at the plan-review approval gate before execution continues. */
	editedPlan?: {
		excludedStepIds: string[];
	};
}

export interface OrchestrationSink {
	onStateChanged(state: WorkflowState): void | Promise<void>;
	requestApproval(draft: Draft, state: WorkflowState): Promise<DraftDecision>;
}

export interface SalesDatasetPreview {
	tableName: 'Customer' | 'Product' | 'Orders' | 'Sales';
	mode: 'deterministic' | 'ai-enriched';
	schema: Array<{
		name: string;
		type: string;
		description: string;
	}>;
	sampleRows: Array<Record<string, string | number>>;
	csvPreview: string;
}

export interface SyntheticDataResult {
	datasets: SalesDatasetPreview[];
	enrichmentValues: {
		customerSegments: string[];
		productCategories: string[];
		salesRegions: string[];
	};
}

export interface MetadataMapping {
	sourceTable: string;
	targetTable: string;
	primaryKey: string;
	loadType: 'full' | 'incremental';
	incrementalStrategy: string;
	watermarkColumn: string;
	description: string;
}

export interface MetadataDraftPayload {
	mappings: MetadataMapping[];
	notes: string[];
}

export interface DatabricksNotebookTemplate {
	name: string;
	layer: 'bronze' | 'silver' | 'gold';
	language: 'python' | 'sql';
	source: string;
}

export interface DatabricksDraftPayload {
	notebooks: DatabricksNotebookTemplate[];
	deltaTables: Array<{
		name: string;
		layer: 'bronze' | 'silver' | 'gold';
		partitioning: string;
		purpose: string;
	}>;
	jobDefinitions: Array<{
		name: string;
		tasks: string[];
		schedule: string;
	}>;
	workflowDefinitions: Array<{
		name: string;
		sequence: string[];
		approvalGate: string;
	}>;
	bundleYaml: string;
	deploymentPlan: string[];
}

export interface PowerBIMeasure {
	name: string;
	expression: string;
	description: string;
}

export interface PowerBIColumn {
	name: string;
	dataType: 'string' | 'int64' | 'decimal' | 'double' | 'dateTime' | 'boolean';
	businessMeaning: string;
}

export interface PowerBIDataConnection {
	connectivityMode: 'DirectQuery' | 'Import';
	connector: 'Databricks';
	serverHostname: string;
	httpPath: string;
	catalog: string;
	schema: string;
	table: string;
	sqlEndpointQuery: string;
	powerQueryM: string;
	notes: string[];
}

export interface PowerBIDraftPayload {
	businessSummary: string;
	formatPriority: Array<'TMDL' | 'PBIP' | 'Custom JSON'>;
	dataConnection: PowerBIDataConnection;
	semanticModel: {
		tables: Array<{
			name: string;
			columns: PowerBIColumn[];
		}>;
		relationships: Array<{
			from: string;
			to: string;
			cardinality: string;
		}>;
		measures: PowerBIMeasure[];
		tmdl: string;
	};
	visualPlan: Array<{
		name: string;
		type: string;
		fields: string[];
		intent: string;
	}>;
	reportPages: Array<{
		name: string;
		businessQuestion: string;
		visuals: string[];
	}>;
	publishingRules: string[];
}

export interface FinalApprovalPayload {
	summary: FinalSummary;
	approvalRules: string[];
}

export interface PlanReviewPayload {
	plan: AdaptivePlan;
}

export interface BusinessReportDraftPayload {
	reportIntent: string;
	dataSources: string[];
	detectedFields: Array<{
		name: string;
		type: string;
		businessMeaning: string;
	}>;
	cleaningOperations: string[];
	businessQuestions: string[];
	visuals: Array<{
		name: string;
		type: string;
		fields: string[];
		businessQuestion: string;
	}>;
	recommendations: string[];
}

export interface ExternalConnectionDraftPayload {
	connectionName: string;
	sourceSystem: string;
	connectionType: 'github' | 'cloud-storage' | 'database' | 'api' | 'unknown';
	requiredSecrets: string[];
	validationSteps: string[];
	usageNotes: string[];
}

export interface WorkspaceFolderDraftPayload {
	workspacePath: string;
	folders: string[];
	commands: string[];
	reason: string;
}

export interface NotebookDraftPayload {
	workspacePath: string;
	notebooks: Array<{
		name: string;
		language: 'python' | 'sql';
		purpose: string;
		source: string;
	}>;
	parameters: Array<{
		name: string;
		description: string;
		required: boolean;
	}>;
	manualRunInstructions: string[];
}

export interface DataDiscoveryTable {
	schema: string;
	table: string;
	estimatedRows: number;
	columns: Array<{ name: string; type: string; nullable: boolean }>;
}

export interface DataDiscoveryPayload {
	sourceDescription: string;
	catalog: DataDiscoveryTable[];
	relationships: Array<{ from: string; to: string; type: string }>;
	qualityObservations: string[];
}

export interface ValidationCheck {
	name: string;
	target: string;
	status: 'passed' | 'failed';
	detail: string;
}

export interface ValidationReportPayload {
	checks: ValidationCheck[];
	overallStatus: 'passed' | 'failed';
	failedCheckCount: number;
}

export interface FixProposalPayload {
	failureSummary: string;
	rootCause: string;
	proposedChanges: Array<{ file: string; change: string }>;
	risk: string;
	verificationPlan: string[];
}

export interface KPIDefinition {
	name: string;
	category: 'revenue' | 'profitability' | 'customer' | 'growth' | 'operational';
	expression: string;
	description: string;
}

export interface KPIReviewPayload {
	kpis: KPIDefinition[];
	notes: string[];
}

export interface ReportVisual {
	name: string;
	type: string;
	fields: string[];
	intent: string;
}

export interface ReportPageDefinition {
	name: string;
	purpose: string;
	visuals: ReportVisual[];
}

export interface ReportReviewPayload {
	pages: ReportPageDefinition[];
	pbirNotes: string[];
	navigationNotes: string[];
}
