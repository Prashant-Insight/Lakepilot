import { randomUUID } from 'crypto';
import {
	AdaptivePlan,
	AgentCapability,
	Artifact,
	BusinessReportDraftPayload,
	DatabricksWorkspaceConnection,
	Draft,
	ExternalConnectionDraftPayload,
	MetadataDraftPayload,
	NotebookDraftPayload,
	PlanReviewPayload,
	PowerBIColumn,
	PowerBIDataConnection,
	PowerBIDraftPayload,
	SqlConnectionSummary,
	SyntheticDataResult,
	UserIntent,
} from './domain';

export interface PowerBIBuildContext {
	businessReport?: BusinessReportDraftPayload;
	cleanTable: { catalog: string; schema: string; table: string };
	workspaceHost: string;
}

export interface AdaptiveAgentResult<TPayload = unknown> {
	artifacts: Artifact[];
	draft?: Draft<TPayload>;
	output?: TPayload;
	completedLabel: string;
}

const now = () => new Date().toISOString();
const uuid = () => randomUUID();

export class IntentPlannerAgent {
	readonly name = 'MasterPlannerAgent';

	createPlan(prompt: string, workspace: DatabricksWorkspaceConnection, mode: 'plan' | 'work', connection?: SqlConnectionSummary): AdaptivePlan {
		const intent = inferIntent(prompt, connection);
		const steps = [
			{
				id: 'plan-review',
				label: 'Review adaptive plan',
				agentName: this.name,
				capability: 'master-plan' as const,
				reason: 'Confirm the selected workspace, connection, interpreted intent, suggested actions, and agent routing before work begins.',
				approvalDraftType: 'plan-review' as const,
			},
			...intent.capabilities.map(capability => ({
				id: capability,
				label: labelForCapability(capability),
				agentName: agentForCapability(capability),
				capability,
				reason: reasonForCapability(capability, intent),
				approvalDraftType: approvalForCapability(capability),
			})),
		];

		return {
			planId: uuid(),
			mode,
			workspace,
			connection,
			intent,
			steps,
			skippedCapabilities: skippedCapabilities(intent.capabilities),
			warnings: intent.dataSources.length === 0 ? ['No concrete data source was detected. The generated notebook will expose parameters for data location at run time.'] : [],
		};
	}

	createDraft(plan: AdaptivePlan): Draft<PlanReviewPayload> {
		return {
			draftId: uuid(),
			draftType: 'plan-review',
			approvalRequired: true,
			title: 'Review adaptive orchestration plan',
			agentName: this.name,
			status: 'pending',
			createdAt: now(),
			payload: { plan },
		};
	}
}

export class BusinessUnderstandingAgent {
	readonly name = 'BusinessUnderstandingAgent';

	async execute(plan: AdaptivePlan): Promise<AdaptiveAgentResult<BusinessReportDraftPayload>> {
		const payload = createBusinessReportPayload(plan.intent);
		return {
			completedLabel: 'Business understanding and report specification generated',
			artifacts: [{
				id: uuid(),
				name: 'business-report-spec.json',
				type: 'business-report-review',
				agentName: this.name,
				summary: `${payload.businessQuestions.length} business questions and ${payload.visuals.length} report visuals proposed.`,
				details: payload,
			}],
			draft: {
				draftId: uuid(),
				draftType: 'business-report-review',
				approvalRequired: true,
				title: 'Review business understanding and report plan',
				agentName: this.name,
				status: 'pending',
				createdAt: now(),
				payload,
			},
		};
	}
}

export class AdaptiveDatabricksAgent {
	readonly name = 'DatabricksAgent';

	async execute(plan: AdaptivePlan): Promise<AdaptiveAgentResult<NotebookDraftPayload>> {
		const workspacePath = `/Workspace/Users/${plan.workspace.profileName ?? 'lakepilot'}/lakepilot/${slug(plan.intent.scenario)}`;
		const payload: NotebookDraftPayload = {
			workspacePath,
			notebooks: [
				{
					name: '01_ingest_and_profile.py',
					language: 'python',
					purpose: 'Load JSON or CSV data from a request parameter, infer schema, and create a profiled Delta table.',
					source: createIngestionNotebookSource(plan),
				},
				{
					name: '02_clean_and_prepare.py',
					language: 'python',
					purpose: 'Apply prompt-driven cleaning operations and create a clean reporting table.',
					source: createCleaningNotebookSource(plan),
				},
			],
			parameters: [
				{ name: 'input_path_or_url', description: 'GitHub raw URL, DBFS path, Unity Catalog volume path, or cloud URL for JSON/CSV input.', required: true },
				{ name: 'input_format', description: 'json or csv. Auto is supported for common file extensions.', required: false },
				{ name: 'target_catalog', description: 'Unity Catalog catalog for generated Delta tables.', required: false },
				{ name: 'target_schema', description: 'Schema/database for generated Delta tables.', required: false },
			],
			manualRunInstructions: [
				'Create the workspace folder after approving this draft.',
				'Upload notebooks to the selected Databricks workspace or add them to a Databricks Asset Bundle.',
				'Run the ingest notebook with input_path_or_url and inspect the profiling output before publishing downstream tables.',
			],
		};

		return {
			completedLabel: 'Databricks notebook draft generated',
			artifacts: [{
				id: uuid(),
				name: 'adaptive-databricks-notebooks',
				type: 'notebook-review',
				agentName: this.name,
				summary: `${payload.notebooks.length} parameterized notebooks prepared for ${plan.workspace.workspaceName}.`,
				details: payload,
			}],
			draft: {
				draftId: uuid(),
				draftType: 'deployment-review',
				approvalRequired: true,
				title: 'Review Databricks notebook and workspace folder plan',
				agentName: this.name,
				status: 'pending',
				createdAt: now(),
				payload,
			},
		};
	}
}

export class JobPipelineAgent {
	readonly name = 'JobPipelineAgent';

	async execute(plan: AdaptivePlan): Promise<AdaptiveAgentResult> {
		const payload = {
			name: `${slug(plan.intent.scenario)}_job`,
			workspacePath: `/Workspace/Users/${plan.workspace.profileName ?? 'lakepilot'}/lakepilot/${slug(plan.intent.scenario)}`,
			tasks: [
				{ taskKey: 'ingest_profile', type: 'notebook', dependsOn: [], purpose: 'Load and profile source data.' },
				{ taskKey: 'clean_prepare', type: 'notebook', dependsOn: ['ingest_profile'], purpose: 'Clean data and write curated Delta output.' },
			],
			jobJson: {
				name: `${slug(plan.intent.scenario)}_job`,
				tasks: [
					{ task_key: 'ingest_profile', notebook_task: { notebook_path: './01_ingest_and_profile.py' } },
					{ task_key: 'clean_prepare', depends_on: [{ task_key: 'ingest_profile' }], notebook_task: { notebook_path: './02_clean_and_prepare.py' } },
				],
			},
			manualRunInstructions: ['Approve this draft before creating a Databricks job.', 'Validate cluster policy, permissions, and schedule manually before deployment.'],
		};

		return {
			completedLabel: 'Databricks job pipeline draft generated',
			artifacts: [{ id: uuid(), name: 'databricks-job-pipeline.json', type: 'deployment-review', agentName: this.name, summary: `${payload.tasks.length} job tasks proposed.`, details: payload }],
			draft: {
				draftId: uuid(),
				draftType: 'deployment-review',
				approvalRequired: true,
				title: 'Review Databricks job pipeline draft',
				agentName: this.name,
				status: 'pending',
				createdAt: now(),
				payload,
			},
		};
	}
}

export class ExternalConnectionAgent {
	readonly name = 'ExternalConnectionAgent';

	async execute(plan: AdaptivePlan): Promise<AdaptiveAgentResult<ExternalConnectionDraftPayload>> {
		const sourceSystem = plan.intent.dataSources.find(source => /github|http|https|csv|json/i.test(source)) ?? 'external data source';
		const payload: ExternalConnectionDraftPayload = {
			connectionName: `${slug(plan.intent.scenario)}_source_connection`,
			sourceSystem,
			connectionType: /github/i.test(sourceSystem) ? 'github' : /https?:/i.test(sourceSystem) ? 'api' : /csv|json/i.test(sourceSystem) ? 'cloud-storage' : 'unknown',
			requiredSecrets: /private|token|auth/i.test(plan.intent.rawPrompt) ? ['PAT or service credential stored in a Databricks secret scope'] : [],
			validationSteps: ['Confirm the URL or path is reachable from the selected Databricks workspace.', 'Validate credentials without storing secrets in generated notebooks.', 'Run a small sample read before creating persistent tables.'],
			usageNotes: ['This draft does not create the connection automatically.', 'Use Databricks secrets or workspace connections for authenticated sources.'],
		};

		return {
			completedLabel: 'External connection draft generated',
			artifacts: [{ id: uuid(), name: 'external-connection-plan.json', type: 'external-connection-review', agentName: this.name, summary: `Connection plan for ${payload.sourceSystem}.`, details: payload }],
			draft: {
				draftId: uuid(),
				draftType: 'external-connection-review',
				approvalRequired: true,
				title: 'Review external connection plan',
				agentName: this.name,
				status: 'pending',
				createdAt: now(),
				payload,
			},
		};
	}
}

export class AdaptiveMetadataAgent {
	readonly name = 'MetadataAgent';

	async execute(plan: AdaptivePlan): Promise<AdaptiveAgentResult<MetadataDraftPayload>> {
		const payload: MetadataDraftPayload = {
			mappings: [{
				sourceTable: 'raw_input',
				targetTable: 'clean_report_source',
				primaryKey: 'record_id',
				loadType: 'incremental',
				incrementalStrategy: 'merge on record_id when present; otherwise append with ingestion timestamp',
				watermarkColumn: 'event_date or _lakepilot_ingested_at',
				description: `Prompt-specific metadata mapping for ${plan.intent.scenario}.`,
			}],
			notes: [
				'Metadata was generated because the prompt asked for mappings, keys, watermarks, incremental loading, or governed ingestion.',
				'This draft is not written to a metadata store automatically.',
			],
		};

		return {
			completedLabel: 'Metadata mapping draft generated',
			artifacts: [{ id: uuid(), name: 'adaptive-metadata-grid.json', type: 'metadata-grid', agentName: this.name, summary: 'Prompt-specific metadata mapping prepared for review.', details: payload }],
			draft: {
				draftId: uuid(),
				draftType: 'metadata-grid',
				approvalRequired: true,
				title: 'Review prompt-specific metadata mappings',
				agentName: this.name,
				status: 'pending',
				createdAt: now(),
				payload,
			},
		};
	}
}

export class AdaptiveSyntheticDataAgent {
	readonly name = 'SyntheticDataAgent';

	async execute(plan: AdaptivePlan): Promise<AdaptiveAgentResult<SyntheticDataResult>> {
		const rows = [
			{ record_id: 'DEMO-001', event_date: '2026-01-01', entity_name: 'Sample A', metric_value: 1200 },
			{ record_id: 'DEMO-002', event_date: '2026-01-02', entity_name: 'Sample B', metric_value: 845 },
			{ record_id: 'DEMO-003', event_date: '2026-01-03', entity_name: 'Sample C', metric_value: 1630 },
		];
		const csvPreview = ['record_id,event_date,entity_name,metric_value', ...rows.map(row => `${row.record_id},${row.event_date},${row.entity_name},${row.metric_value}`)].join('\n');
		const output: SyntheticDataResult = {
			datasets: [{
				tableName: 'Sales',
				mode: 'deterministic',
				schema: [
					{ name: 'record_id', type: 'string', description: 'Synthetic record key.' },
					{ name: 'event_date', type: 'date', description: 'Synthetic date for trends.' },
					{ name: 'entity_name', type: 'string', description: 'Synthetic reporting entity.' },
					{ name: 'metric_value', type: 'decimal', description: 'Synthetic metric value.' },
				],
				sampleRows: rows,
				csvPreview,
			}],
			enrichmentValues: { customerSegments: [], productCategories: [plan.intent.scenario], salesRegions: [] },
		};

		return {
			completedLabel: 'Synthetic sample generated',
			artifacts: [{ id: uuid(), name: 'adaptive-synthetic-preview.csv', type: 'csv-preview', agentName: this.name, summary: `Synthetic sample generated for ${plan.intent.scenario}.`, details: output.datasets[0] }],
			output,
		};
	}
}

export class AdaptivePowerBIAgent {
	readonly name = 'PowerBIAgent';

	async execute(plan: AdaptivePlan, context?: PowerBIBuildContext): Promise<AdaptiveAgentResult<PowerBIDraftPayload>> {
		const cleanTable = context?.cleanTable ?? { catalog: 'main', schema: 'lakepilot_demo', table: 'clean_report_source' };
		const workspaceHost = context?.workspaceHost ?? plan.workspace.host;
		const tableName = pascalFromTable(cleanTable.table);

		const columns = derivePowerBIColumns(context?.businessReport);
		const measures = deriveMeasures(tableName, columns);
		const dataConnection = buildDatabricksConnection(workspaceHost, cleanTable);
		const visualPlan = deriveVisualPlan(tableName, columns, measures);
		const reportPages = deriveReportPages(context?.businessReport, visualPlan);

		const payload: PowerBIDraftPayload = {
			businessSummary: context?.businessReport?.reportIntent
				? `Report built end-to-end from the business understanding step: ${context.businessReport.reportIntent}`
				: `Report built from the cleaned Databricks Delta table ${cleanTable.catalog}.${cleanTable.schema}.${cleanTable.table}.`,
			formatPriority: ['TMDL', 'PBIP', 'Custom JSON'],
			dataConnection,
			semanticModel: {
				tables: [{ name: tableName, columns }],
				relationships: [],
				measures,
				tmdl: buildTmdl(tableName, columns, measures),
			},
			visualPlan,
			reportPages,
			publishingRules: [
				`Connects live to Databricks SQL endpoint ${dataConnection.serverHostname} (${dataConnection.connectivityMode}).`,
				'Apply & Deploy writes a PBIP project (model.tmdl + expressions.tmdl + report) you can open in Power BI Desktop or publish via the Fabric/Power BI REST API.',
				`Replace the placeholder HTTP path (${dataConnection.httpPath}) with your real SQL warehouse path before publishing.`,
			],
		};

		return {
			completedLabel: 'Power BI semantic model + report drafted from data and business requirements',
			artifacts: [{ id: uuid(), name: 'adaptive-powerbi-model.tmdl', type: 'semantic-model-review', agentName: this.name, summary: `${measures.length} measures, ${columns.length} columns, ${visualPlan.length} visuals over a Databricks SQL endpoint.`, details: payload }],
			draft: {
				draftId: uuid(),
				draftType: 'semantic-model-review',
				approvalRequired: true,
				title: 'Review Power BI semantic model + Databricks SQL endpoint report',
				agentName: this.name,
				status: 'pending',
				createdAt: now(),
				payload,
			},
		};
	}
}

function derivePowerBIColumns(report?: BusinessReportDraftPayload): PowerBIColumn[] {
	const columns: PowerBIColumn[] = [];
	const seen = new Set<string>();
	const push = (name: string, dataType: PowerBIColumn['dataType'], businessMeaning: string) => {
		const key = name.toLowerCase();
		if (seen.has(key)) {
			return;
		}
		seen.add(key);
		columns.push({ name, dataType, businessMeaning });
	};

	if (report?.detectedFields?.length) {
		for (const field of report.detectedFields) {
			push(field.name, mapToPowerBIType(field.type), field.businessMeaning);
		}
	} else {
		push('record_id', 'string', 'Stable row identifier from the cleaned Delta table.');
		push('event_date', 'dateTime', 'Date used for time-based trends.');
		push('entity_name', 'string', 'Reporting entity / dimension.');
		push('metric_value', 'decimal', 'Primary numeric KPI.');
	}

	push('quality_status', 'string', 'Data quality flag emitted by the cleaning notebook.');
	return columns;
}

function mapToPowerBIType(type: string): PowerBIColumn['dataType'] {
	const value = type.toLowerCase();
	if (/date|time|timestamp/.test(value)) {
		return 'dateTime';
	}
	if (/decimal|numeric|money|currency/.test(value)) {
		return 'decimal';
	}
	if (/double|float|real/.test(value)) {
		return 'double';
	}
	if (/int|long|bigint/.test(value)) {
		return 'int64';
	}
	if (/bool/.test(value)) {
		return 'boolean';
	}
	return 'string';
}

function deriveMeasures(tableName: string, columns: PowerBIColumn[]) {
	const measures = [{ name: 'Record Count', expression: `COUNTROWS(${tableName})`, description: 'Total rows available for reporting.' }];
	const numericColumns = columns.filter(column => column.dataType === 'decimal' || column.dataType === 'double' || column.dataType === 'int64');
	for (const column of numericColumns) {
		measures.push({
			name: `Total ${titleCase(column.name)}`,
			expression: `SUM(${tableName}[${column.name}])`,
			description: `Sum of ${column.name} (${column.businessMeaning}).`,
		});
		measures.push({
			name: `Average ${titleCase(column.name)}`,
			expression: `AVERAGE(${tableName}[${column.name}])`,
			description: `Average of ${column.name}.`,
		});
	}
	return measures;
}

function buildDatabricksConnection(workspaceHost: string, table: { catalog: string; schema: string; table: string }): PowerBIDataConnection {
	const serverHostname = hostnameOnly(workspaceHost);
	const httpPath = '/sql/1.0/warehouses/<your-sql-warehouse-id>';
	const fqn = `${table.catalog}.${table.schema}.${table.table}`;
	const sqlEndpointQuery = `SELECT * FROM ${fqn}`;
	const powerQueryM = [
		'Source = Databricks.Catalogs(',
		`    "${serverHostname}",`,
		`    "${httpPath}",`,
		'    [Catalog=null, Database=null, EnableAutomaticProxyDiscovery=null]',
		'),',
		`    ${table.catalog} = Source{[Name="${table.catalog}",Kind="Database"]}[Data],`,
		`    ${table.schema} = ${table.catalog}{[Name="${table.schema}",Kind="Schema"]}[Data],`,
		`    ${table.table} = ${table.schema}{[Name="${table.table}",Kind="Table"]}[Data]`,
	].join('\n');

	return {
		connectivityMode: 'DirectQuery',
		connector: 'Databricks',
		serverHostname,
		httpPath,
		catalog: table.catalog,
		schema: table.schema,
		table: table.table,
		sqlEndpointQuery,
		powerQueryM,
		notes: [
			'Uses the native Databricks (Azure Databricks) connector against a SQL warehouse / SQL endpoint.',
			'DirectQuery keeps the report live against governed Unity Catalog data; switch to Import for cached extracts.',
			'Authenticate with Microsoft Entra ID (AAD) or a Databricks personal access token at publish time.',
		],
	};
}

function deriveVisualPlan(tableName: string, columns: PowerBIColumn[], measures: Array<{ name: string }>) {
	const dateColumn = columns.find(column => column.dataType === 'dateTime');
	const dimensionColumn = columns.find(column => column.dataType === 'string' && column.name !== 'quality_status');
	const totalMeasure = measures.find(measure => measure.name.startsWith('Total'))?.name ?? 'Record Count';

	const visuals: PowerBIDraftPayload['visualPlan'] = [
		{ name: 'Headline KPI', type: 'card', fields: [`[${totalMeasure}]`], intent: 'Show the primary metric total.' },
		{ name: 'Record Count KPI', type: 'card', fields: ['[Record Count]'], intent: 'Show report-ready row count.' },
	];
	if (dateColumn) {
		visuals.push({ name: 'Trend Over Time', type: 'line chart', fields: [`${tableName}[${dateColumn.name}]`, `[${totalMeasure}]`], intent: 'Show the main measure over time.' });
	}
	if (dimensionColumn) {
		visuals.push({ name: 'Top Contributors', type: 'bar chart', fields: [`${tableName}[${dimensionColumn.name}]`, `[${totalMeasure}]`], intent: 'Rank entities by the main metric.' });
	}
	visuals.push({ name: 'Data Quality', type: 'donut chart', fields: [`${tableName}[quality_status]`, '[Record Count]'], intent: 'Surface records needing review.' });
	return visuals;
}

function deriveReportPages(report: BusinessReportDraftPayload | undefined, visualPlan: PowerBIDraftPayload['visualPlan']) {
	const visualNames = visualPlan.map(visual => visual.name);
	const questions = report?.businessQuestions?.length
		? report.businessQuestions
		: ['What are the key totals and trends?', 'Which entities drive the result?', 'What needs data quality review?'];
	return questions.map((question, index) => ({
		name: `Page ${index + 1}`,
		businessQuestion: question,
		visuals: index === 0 ? visualNames : visualNames.slice(1),
	}));
}

function buildTmdl(tableName: string, columns: PowerBIColumn[], measures: Array<{ name: string; expression: string }>): string {
	const columnLines = columns.map(column => `  column ${column.name}\n    dataType: ${column.dataType}\n    sourceColumn: ${column.name}`).join('\n');
	const measureLines = measures.map(measure => `  measure '${measure.name}' = ${measure.expression}`).join('\n');
	return [
		`table ${tableName}`,
		columnLines,
		measureLines,
		'',
		`  partition ${tableName} = m`,
		'    mode: directQuery',
		'    source = DatabricksSource',
	].join('\n');
}

function hostnameOnly(host: string): string {
	try {
		return new URL(host).hostname;
	} catch {
		return host.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
	}
}

function pascalFromTable(table: string): string {
	return table.split(/[^a-z0-9]+/i).filter(Boolean).map(part => part.charAt(0).toUpperCase() + part.slice(1)).join('') || 'CleanData';
}

function titleCase(value: string): string {
	return value.split(/[^a-z0-9]+/i).filter(Boolean).map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(' ') || value;
}

function inferIntent(prompt: string, connection?: SqlConnectionSummary): UserIntent {
	const text = prompt.toLowerCase();
	const capabilities = new Set<AgentCapability>();
	const dataSources = detectDataSources(prompt);
	const requestedOutputs: string[] = [];
	const suggestedActions: string[] = [];

	const needsExternalConnection = /connection|external|github|http|api|blob|s3|adls/.test(text);
	const needsDataDiscovery = /database|schema|discover|profile|relationship|catalog|medallion|\bsql\b/.test(text) || Boolean(connection);
	const needsSyntheticData = /synthetic|fake data|sample data|generate data/.test(text);
	const needsMetadata = /metadata|mapping|watermark|incremental|primary key|schema mapping|medallion|bronze|silver|gold/.test(text);
	const needsDatabricksAssets = /notebook|databricks|delta|clean|transform|ingest|json|csv|github|workspace folder|folder/.test(text) || /job|pipeline|workflow|schedule|task/.test(text);
	const needsPowerBIAssets = /power bi|powerbi|semantic model|tmdl|pbip|measure|dashboard/.test(text) || /report|visual|chart|dashboard|business understanding|clean report/.test(text);
	let needsValidation = /valida|quality check|row count|constraint/.test(text);
	let needsKpi = /\bkpis?\b|revenue|profit|customer retention|average order value|sales growth|business metric|executive measure/.test(text);

	capabilities.add('business-understanding');
	if (needsDataDiscovery) {
		capabilities.add('data-discovery');
		requestedOutputs.push('data discovery catalog');
	}
	if (needsSyntheticData) {
		capabilities.add('synthetic-data');
		requestedOutputs.push('synthetic data');
	}
	if (needsMetadata) {
		capabilities.add('metadata');
		requestedOutputs.push('metadata mappings');
	}
	if (needsDatabricksAssets) {
		capabilities.add('databricks-assets');
		requestedOutputs.push('Databricks notebook/job assets');
	}
	if (needsDataDiscovery && needsDatabricksAssets) {
		needsValidation = true;
	}
	if (needsValidation) {
		capabilities.add('validation');
		requestedOutputs.push('validation report');
	}
	if (needsDataDiscovery && needsPowerBIAssets) {
		needsKpi = true;
	}
	if (needsKpi) {
		capabilities.add('kpi');
		requestedOutputs.push('business KPIs');
	}
	if (needsPowerBIAssets) {
		capabilities.add('powerbi-assets');
		requestedOutputs.push('Power BI semantic/report assets');
	}
	if (needsExternalConnection) {
		capabilities.add('external-connection');
		requestedOutputs.push('external connection plan');
	}

	if (capabilities.size === 1) {
		capabilities.add('databricks-assets');
		suggestedActions.push('Create a parameterized Databricks notebook so the user can provide data at run time.');
	}
	if (!capabilities.has('metadata')) {
		suggestedActions.push('Skip metadata mapping because the prompt does not request governed ingestion metadata.');
	}
	if (!capabilities.has('synthetic-data')) {
		suggestedActions.push('Skip synthetic data because the prompt references existing or user-provided data.');
	}
	if (!capabilities.has('powerbi-assets') && /report|business|trend|kpi|visual/.test(text)) {
		suggestedActions.push('Consider adding Power BI semantic model output if the report needs publishing.');
	}

	return {
		rawPrompt: prompt,
		scenario: summarizeScenario(prompt),
		dataSources,
		requestedOutputs: requestedOutputs.length ? Array.from(new Set(requestedOutputs)) : ['Databricks-ready notebook draft'],
		suggestedActions,
		capabilities: Array.from(capabilities),
	};
}

function detectDataSources(prompt: string): string[] {
	const sources = new Set<string>();
	const urlMatches = prompt.match(/https?:\/\/\S+/g) ?? [];
	for (const url of urlMatches) {
		sources.add(url.replace(/[),.]+$/, ''));
	}
	if (/github/i.test(prompt)) {
		sources.add('GitHub data source');
	}
	if (/csv/i.test(prompt)) {
		sources.add('CSV input');
	}
	if (/json/i.test(prompt)) {
		sources.add('JSON input');
	}
	return Array.from(sources);
}

function summarizeScenario(prompt: string) {
	const normalized = prompt.replace(/\s+/g, ' ').trim();
	if (normalized.length <= 80) {
		return normalized || 'LakePilot adaptive data task';
	}
	return `${normalized.slice(0, 77)}...`;
}

function skippedCapabilities(selected: AgentCapability[]) {
	const all: AgentCapability[] = ['synthetic-data', 'metadata', 'databricks-assets', 'powerbi-assets', 'business-understanding', 'external-connection', 'data-discovery', 'validation', 'kpi'];
	return all.filter(capability => !selected.includes(capability)).map(capability => ({ capability, reason: `Prompt did not explicitly require ${capability}.` }));
}

function labelForCapability(capability: AgentCapability) {
	switch (capability) {
		case 'business-understanding': return 'Business understanding and report intent';
		case 'synthetic-data': return 'Synthetic data generation';
		case 'metadata': return 'Metadata mapping draft';
		case 'databricks-assets': return 'Databricks workspace assets';
		case 'powerbi-assets': return 'Power BI semantic/report assets';
		case 'external-connection': return 'External connection draft';
		case 'data-discovery': return 'Data discovery, catalog, and profiling';
		case 'validation': return 'Validate generated assets';
		case 'kpi': return 'Business KPI generation';
	}
}

function agentForCapability(capability: AgentCapability) {
	switch (capability) {
		case 'business-understanding': return 'BusinessUnderstandingAgent';
		case 'synthetic-data': return 'SyntheticDataAgent';
		case 'metadata': return 'MetadataAgent';
		case 'databricks-assets': return 'DatabricksAgent';
		case 'powerbi-assets': return 'PowerBIAgent';
		case 'external-connection': return 'ExternalConnectionAgent';
		case 'data-discovery': return 'DataDiscoveryAgent';
		case 'validation': return 'ValidationAgent';
		case 'kpi': return 'KPIAgent';
	}
}

function reasonForCapability(capability: AgentCapability, intent: UserIntent) {
	const sourceText = intent.dataSources.length ? ` Data source hints: ${intent.dataSources.join(', ')}.` : '';
	switch (capability) {
		case 'business-understanding': return `The user needs the request interpreted into business outputs.${sourceText}`;
		case 'synthetic-data': return 'The prompt asks to generate sample or synthetic data.';
		case 'metadata': return 'The prompt asks for metadata, mapping, keys, incremental load, medallion layers, or governance details.';
		case 'databricks-assets': return 'The prompt requires Databricks execution assets such as notebooks, workspace folders, transformations, jobs, or pipelines.';
		case 'powerbi-assets': return 'The prompt requires reporting, visuals, semantic models, measures, or dashboard-ready output.';
		case 'external-connection': return 'The prompt references GitHub, an external URL, API, storage, or connection setup.';
		case 'data-discovery': return 'The prompt references a database, schema, or connected source that should be profiled before building the pipeline.';
		case 'validation': return 'Generated Databricks assets against a discovered data source should be validated before deployment.';
		case 'kpi': return 'The prompt asks for business KPIs, metrics, or executive measures.';
	}
}

function approvalForCapability(capability: AgentCapability) {
	switch (capability) {
		case 'metadata': return 'metadata-grid' as const;
		case 'databricks-assets': return 'deployment-review' as const;
		case 'powerbi-assets': return 'semantic-model-review' as const;
		case 'business-understanding': return 'business-report-review' as const;
		case 'external-connection': return 'external-connection-review' as const;
		case 'data-discovery': return 'data-discovery-review' as const;
		case 'validation': return 'validation-report' as const;
		case 'kpi': return 'kpi-review' as const;
		case 'synthetic-data': return undefined;
	}
}

function createBusinessReportPayload(intent: UserIntent): BusinessReportDraftPayload {
	return {
		reportIntent: intent.scenario,
		dataSources: intent.dataSources,
		detectedFields: [
			{ name: 'record_id', type: 'string', businessMeaning: 'Stable row identifier inferred or generated during ingestion.' },
			{ name: 'event_date', type: 'date', businessMeaning: 'Date used for time-based trends when present in source data.' },
			{ name: 'metric_value', type: 'decimal', businessMeaning: 'Numeric value used for KPI and aggregation visuals when present.' },
		],
		cleaningOperations: ['Infer schema from JSON/CSV sample.', 'Normalize column names to snake_case.', 'Trim strings and parse dates.', 'Drop exact duplicate records.', 'Write a clean Delta table for report consumption.'],
		businessQuestions: ['What are the key totals and trends in the supplied data?', 'Which entities contribute most to the main metric?', 'What records need data quality review?'],
		visuals: [
			{ name: 'Summary KPI', type: 'card', fields: ['metric_value'], businessQuestion: 'What is the headline value?' },
			{ name: 'Trend Over Time', type: 'line chart', fields: ['event_date', 'metric_value'], businessQuestion: 'How does performance change over time?' },
			{ name: 'Top Contributors', type: 'bar chart', fields: ['entity_name', 'metric_value'], businessQuestion: 'Which entities drive the result?' },
		],
		recommendations: intent.suggestedActions,
	};
}

function createIngestionNotebookSource(plan: AdaptivePlan) {
	return [
		'# Databricks notebook source',
		'dbutils.widgets.text("input_path_or_url", "", "Input path or URL")',
		'dbutils.widgets.text("input_format", "auto", "Input format: auto/json/csv")',
		'dbutils.widgets.text("target_catalog", "main", "Target catalog")',
		'dbutils.widgets.text("target_schema", "lakepilot_demo", "Target schema")',
		'',
		'from pyspark.sql import functions as F',
		'',
		'input_path_or_url = dbutils.widgets.get("input_path_or_url")',
		'input_format = dbutils.widgets.get("input_format")',
		'target_catalog = dbutils.widgets.get("target_catalog")',
		'target_schema = dbutils.widgets.get("target_schema")',
		'',
		'if not input_path_or_url:',
		'    raise ValueError("input_path_or_url is required")',
		'',
		'format_hint = input_format.lower()',
		'if format_hint == "auto":',
		'    format_hint = "json" if input_path_or_url.lower().endswith(".json") else "csv"',
		'',
		'reader = spark.read.option("multiLine", True) if format_hint == "json" else spark.read.option("header", True).option("inferSchema", True)',
		'df = reader.format(format_hint).load(input_path_or_url)',
		'profile = df.select([F.count(F.when(F.col(c).isNull(), c)).alias(c) for c in df.columns])',
		'display(profile)',
		'',
		'spark.sql(f"CREATE SCHEMA IF NOT EXISTS {target_catalog}.{target_schema}")',
		'(df.withColumn("_lakepilot_ingested_at", F.current_timestamp())',
		'   .write.format("delta").mode("overwrite")',
		'   .saveAsTable(f"{target_catalog}.{target_schema}.raw_input"))',
		'',
		`# Planned for workspace: ${plan.workspace.workspaceName}`,
	].join('\n');
}

function createCleaningNotebookSource(plan: AdaptivePlan) {
	return [
		'# Databricks notebook source',
		'dbutils.widgets.text("target_catalog", "main", "Target catalog")',
		'dbutils.widgets.text("target_schema", "lakepilot_demo", "Target schema")',
		'from pyspark.sql import functions as F',
		'',
		'target_catalog = dbutils.widgets.get("target_catalog")',
		'target_schema = dbutils.widgets.get("target_schema")',
		'df = spark.table(f"{target_catalog}.{target_schema}.raw_input")',
		'',
		'def normalize(name: str) -> str:',
		'    return "_".join(name.strip().lower().replace("-", "_").split())',
		'',
		'clean_df = df',
		'for column in df.columns:',
		'    clean_df = clean_df.withColumnRenamed(column, normalize(column))',
		'',
		'clean_df = clean_df.dropDuplicates()',
		'(clean_df.write.format("delta").mode("overwrite")',
		'    .saveAsTable(f"{target_catalog}.{target_schema}.clean_report_source"))',
		'display(clean_df.limit(25))',
		'',
		`# Prompt intent: ${plan.intent.scenario}`,
	].join('\n');
}

function slug(value: string) {
	return value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'lakepilot_task';
}
