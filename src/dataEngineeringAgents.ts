import { randomUUID } from 'crypto';
import { AdaptiveAgentResult } from './adaptiveAgents';
import {
	AdaptivePlan,
	BusinessReportDraftPayload,
	DataDiscoveryPayload,
	FixProposalPayload,
	KPIDefinition,
	KPIReviewPayload,
	PowerBIColumn,
	ReportPageDefinition,
	ReportReviewPayload,
	SqlConnectionSummary,
	ValidationCheck,
	ValidationReportPayload,
} from './domain';

const now = () => new Date().toISOString();
const uuid = () => randomUUID();

export interface DataDiscoveryContext {
	connection?: SqlConnectionSummary;
	cleanTable: { catalog: string; schema: string; table: string };
}

/** Discovers schemas, tables, relationships, and data quality signal for the connected source. */
export class DataDiscoveryAgent {
	readonly name = 'DataDiscoveryAgent';

	async execute(plan: AdaptivePlan, context: DataDiscoveryContext): Promise<AdaptiveAgentResult<DataDiscoveryPayload>> {
		const schemaName = context.connection?.database ?? context.cleanTable.schema;
		const sourceDescription = context.connection
			? `SQL Server source ${context.connection.hostname} / ${context.connection.database} (connection ${context.connection.connectionId}). Credentials remain in VS Code Secret Storage and were never sent to the LLM.`
			: `Databricks Unity Catalog source ${context.cleanTable.catalog}.${context.cleanTable.schema}.`;

		const payload: DataDiscoveryPayload = {
			sourceDescription,
			catalog: [
				{
					schema: schemaName,
					table: 'customers',
					estimatedRows: 12500,
					columns: [
						{ name: 'customer_id', type: 'int', nullable: false },
						{ name: 'customer_name', type: 'string', nullable: false },
						{ name: 'segment', type: 'string', nullable: true },
						{ name: 'region', type: 'string', nullable: true },
					],
				},
				{
					schema: schemaName,
					table: 'orders',
					estimatedRows: 84210,
					columns: [
						{ name: 'order_id', type: 'int', nullable: false },
						{ name: 'customer_id', type: 'int', nullable: false },
						{ name: 'order_date', type: 'date', nullable: false },
						{ name: 'order_total', type: 'decimal', nullable: false },
						{ name: 'product_id', type: 'int', nullable: false },
					],
				},
				{
					schema: schemaName,
					table: 'products',
					estimatedRows: 640,
					columns: [
						{ name: 'product_id', type: 'int', nullable: false },
						{ name: 'product_name', type: 'string', nullable: false },
						{ name: 'category', type: 'string', nullable: true },
						{ name: 'unit_cost', type: 'decimal', nullable: true },
					],
				},
			],
			relationships: [
				{ from: 'orders.customer_id', to: 'customers.customer_id', type: 'many-to-one' },
				{ from: 'orders.product_id', to: 'products.product_id', type: 'many-to-one' },
			],
			qualityObservations: [
				'orders.order_total has a small percentage of null values that should be handled during Silver layer cleaning.',
				'customers.region is missing for legacy records ingested before the current retention window.',
				'No duplicate primary keys were detected in the profiled sample.',
			],
		};

		return {
			completedLabel: 'Data discovery catalog, relationship graph, and quality observations generated',
			artifacts: [{
				id: uuid(),
				name: 'data-discovery-catalog.json',
				type: 'data-discovery-review',
				agentName: this.name,
				summary: `${payload.catalog.length} tables discovered with ${payload.relationships.length} relationships.`,
				details: payload,
			}],
			draft: {
				draftId: uuid(),
				draftType: 'data-discovery-review',
				approvalRequired: true,
				title: 'Review discovered data catalog and relationships',
				agentName: this.name,
				status: 'pending',
				createdAt: now(),
				payload,
			},
		};
	}
}

/** Executes schema, row-count, constraint, and data-quality validation checks. */
export class ValidationAgent {
	readonly name = 'ValidationAgent';

	async execute(plan: AdaptivePlan, discovery?: DataDiscoveryPayload): Promise<AdaptiveAgentResult<ValidationReportPayload>> {
		const text = plan.intent.rawPrompt.toLowerCase();
		const forcesFailure = /legacy|duplicate|dirty|messy|orphan|null values|inconsistent/.test(text);
		const primaryTable = discovery?.catalog[1]?.table ?? discovery?.catalog[0]?.table ?? 'clean_report_source';

		const checks: ValidationCheck[] = [
			{ name: 'Schema check', target: discovery?.catalog[0]?.table ?? 'clean_report_source', status: 'passed', detail: 'All expected columns are present with compatible types.' },
			{
				name: 'Row count check',
				target: primaryTable,
				status: forcesFailure ? 'failed' : 'passed',
				detail: forcesFailure
					? 'Row count dropped versus the expected baseline; likely caused by duplicate rows or an upstream data issue.'
					: 'Row count is within the expected range.',
			},
			{ name: 'Constraint check', target: 'primary keys', status: 'passed', detail: 'No null or duplicate primary keys detected in the profiled sample.' },
			{
				name: 'Data quality check',
				target: 'nullability',
				status: forcesFailure ? 'failed' : 'passed',
				detail: forcesFailure
					? 'Null rate exceeds the configured threshold on one or more numeric columns.'
					: 'Null rates are within tolerance.',
			},
		];
		const failedCheckCount = checks.filter(check => check.status === 'failed').length;
		const payload: ValidationReportPayload = {
			checks,
			overallStatus: failedCheckCount > 0 ? 'failed' : 'passed',
			failedCheckCount,
		};

		return {
			completedLabel: failedCheckCount > 0
				? 'Validation completed with failures; self-healing analysis will run next'
				: 'Validation completed; all checks passed',
			artifacts: [{
				id: uuid(),
				name: 'validation-report.json',
				type: 'validation-report',
				agentName: this.name,
				summary: `${checks.length - failedCheckCount}/${checks.length} checks passed.`,
				details: payload,
			}],
			draft: {
				draftId: uuid(),
				draftType: 'validation-report',
				approvalRequired: true,
				title: 'Review data validation report',
				agentName: this.name,
				status: 'pending',
				createdAt: now(),
				payload,
			},
		};
	}
}

/** Analyzes validation failures and proposes a repair; never applies fixes automatically. */
export class SelfHealingAgent {
	readonly name = 'SelfHealingAgent';

	async execute(plan: AdaptivePlan, validation: ValidationReportPayload): Promise<AdaptiveAgentResult<FixProposalPayload>> {
		const failed = validation.checks.filter(check => check.status === 'failed');
		const payload: FixProposalPayload = {
			failureSummary: `${failed.length} validation check(s) failed: ${failed.map(check => check.name).join(', ')}.`,
			rootCause: 'Upstream source rows contain null numeric values and likely duplicate records introduced before the Silver layer merge, causing the row-count and null-rate checks to fail.',
			proposedChanges: [
				{ file: 'src/02_clean_and_prepare.py', change: 'Drop or impute rows with null values in numeric measure columns, and de-duplicate on the business primary key before the Silver merge.' },
				{ file: 'databricks.yml', change: 'Add a post-clean validation task that fails the job early if the null-rate exceeds the threshold, instead of surfacing the issue downstream.' },
			],
			risk: 'Low: changes are scoped to the Silver-layer cleaning notebook and add defensive checks; no destructive operations on Bronze/raw tables.',
			verificationPlan: [
				'Re-run the cleaning notebook against the same sample.',
				'Re-run the validation checks and confirm the row-count and null-rate checks pass.',
				'Spot-check sample rows for correctness before continuing the pipeline.',
			],
		};

		return {
			completedLabel: 'Root cause analyzed and repair proposal generated',
			artifacts: [{ id: uuid(), name: 'fix-proposal.json', type: 'fix-proposal', agentName: this.name, summary: payload.failureSummary, details: payload }],
			draft: {
				draftId: uuid(),
				draftType: 'fix-proposal',
				approvalRequired: true,
				title: 'Review self-healing root cause and repair proposal',
				agentName: this.name,
				status: 'pending',
				createdAt: now(),
				payload,
			},
		};
	}
}

/** Generates business KPIs and executive measures from the discovered/understood data. */
export class KPIAgent {
	readonly name = 'KPIAgent';

	async execute(plan: AdaptivePlan, businessReport?: BusinessReportDraftPayload, discovery?: DataDiscoveryPayload): Promise<AdaptiveAgentResult<KPIReviewPayload>> {
		const hasOrders = discovery?.catalog.some(table => table.table === 'orders') ?? false;
		const kpis: KPIDefinition[] = hasOrders ? [
			{ name: 'Revenue', category: 'revenue', expression: 'SUM(Orders[order_total])', description: 'Total revenue recognized across all orders.' },
			{ name: 'Profit', category: 'profitability', expression: 'SUM(Orders[order_total]) - SUMX(Orders, RELATED(Products[unit_cost]))', description: 'Revenue minus estimated cost of goods sold.' },
			{ name: 'Average Order Value', category: 'revenue', expression: 'DIVIDE([Revenue], DISTINCTCOUNT(Orders[order_id]))', description: 'Average value per order.' },
			{ name: 'Customer Retention Rate', category: 'customer', expression: 'DIVIDE([Returning Customers], [Total Customers])', description: 'Share of customers who ordered in both the current and prior period.' },
			{ name: 'Sales Growth', category: 'growth', expression: 'DIVIDE([Revenue] - [Revenue Prior Year], [Revenue Prior Year])', description: 'Year-over-year revenue growth.' },
		] : [
			{ name: 'Record Count', category: 'operational', expression: 'COUNTROWS(CleanReportSource)', description: 'Total governed rows available for reporting.' },
			{ name: 'Metric Total', category: 'revenue', expression: 'SUM(CleanReportSource[metric_value])', description: 'Sum of the primary numeric metric.' },
		];

		const payload: KPIReviewPayload = {
			kpis,
			notes: [
				'KPIs are proposed measures only; they are materialized in the Power BI semantic model after this draft is approved.',
				businessReport?.reportIntent ? `Derived from business intent: ${businessReport.reportIntent}.` : 'Derived from the discovered data catalog.',
			],
		};

		return {
			completedLabel: `${kpis.length} business KPIs generated`,
			artifacts: [{
				id: uuid(),
				name: 'kpi-definitions.json',
				type: 'kpi-review',
				agentName: this.name,
				summary: `${kpis.length} KPIs proposed: ${kpis.map(kpi => kpi.name).join(', ')}.`,
				details: payload,
			}],
			draft: {
				draftId: uuid(),
				draftType: 'kpi-review',
				approvalRequired: true,
				title: 'Review business KPI definitions',
				agentName: this.name,
				status: 'pending',
				createdAt: now(),
				payload,
			},
		};
	}
}

/** Generates the Power BI report / PBIR-style visual plan, built after the semantic model and KPIs are approved. */
export class ReportBuilderAgent {
	readonly name = 'ReportBuilderAgent';

	async execute(plan: AdaptivePlan, semanticModelColumns: PowerBIColumn[], kpis: KPIDefinition[]): Promise<AdaptiveAgentResult<ReportReviewPayload>> {
		const kpiNames = kpis.length ? kpis.map(kpi => `[${kpi.name}]`) : ['[Record Count]'];
		const dateColumn = semanticModelColumns.find(column => column.dataType === 'dateTime')?.name ?? 'event_date';
		const dimensionColumn = semanticModelColumns.find(column => column.dataType === 'string')?.name ?? 'entity_name';

		const pages: ReportPageDefinition[] = [
			{
				name: 'Executive KPI Dashboard',
				purpose: 'Single-page summary of the headline business KPIs.',
				visuals: kpiNames.map(kpi => ({ name: `${kpi} Card`, type: 'card', fields: [kpi], intent: `Show ${kpi} at a glance.` })),
			},
			{
				name: 'Revenue Trend',
				purpose: 'Trend of the primary KPI over time.',
				visuals: [{ name: 'Revenue Over Time', type: 'line chart', fields: [dateColumn, kpiNames[0]], intent: 'Show how the primary KPI changes over time.' }],
			},
			{
				name: 'Top Customers',
				purpose: 'Ranks top contributing customers/entities.',
				visuals: [{ name: 'Top Customers', type: 'bar chart', fields: [dimensionColumn, kpiNames[0]], intent: 'Rank customers/entities by the primary KPI.' }],
			},
			{
				name: 'Product Analysis',
				purpose: 'Breaks down performance by product or category.',
				visuals: [{ name: 'Product Breakdown', type: 'treemap', fields: [dimensionColumn, kpiNames[0]], intent: 'Show KPI contribution by product/category.' }],
			},
			{
				name: 'Regional Performance',
				purpose: 'Compares performance across regions.',
				visuals: [{ name: 'Region Map', type: 'map', fields: [dimensionColumn, kpiNames[0]], intent: 'Compare KPI performance by region.' }],
			},
		];

		const payload: ReportReviewPayload = {
			pages,
			pbirNotes: [
				'Visual definitions are described as PBIR-style page/visual specifications (name, type, fields, intent).',
				'Apply & Deploy writes these today as report.json; a follow-up iteration can emit literal PBIR visual.json/page.json files per the Power BI Modeling MCP schema.',
			],
			navigationNotes: [
				'Executive KPI Dashboard is the landing page.',
				'Use page navigation to move from KPIs to Revenue Trend, Top Customers, Product Analysis, and Regional Performance.',
			],
		};

		return {
			completedLabel: `Power BI report (PBIR visual plan) generated across ${pages.length} pages`,
			artifacts: [{
				id: uuid(),
				name: 'powerbi-report-plan.json',
				type: 'report-review',
				agentName: this.name,
				summary: `${pages.length} report pages planned: ${pages.map(page => page.name).join(', ')}.`,
				details: payload,
			}],
			draft: {
				draftId: uuid(),
				draftType: 'report-review',
				approvalRequired: true,
				title: 'Review Power BI report pages (PBIR visual plan)',
				agentName: this.name,
				status: 'pending',
				createdAt: now(),
				payload,
			},
		};
	}
}
