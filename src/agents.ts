import { randomUUID } from 'crypto';
import {
	Artifact,
	DatabricksDraftPayload,
	Draft,
	MetadataDraftPayload,
	PowerBIDraftPayload,
	SalesDatasetPreview,
	SyntheticDataResult,
} from './domain';

export interface AgentResult<TPayload = unknown> {
	artifacts: Artifact[];
	draft?: Draft<TPayload>;
	output?: TPayload;
}

const now = () => new Date().toISOString();
const uuid = () => randomUUID();

function toCsv(rows: Array<Record<string, string | number>>): string {
	const headers = Object.keys(rows[0] ?? {});
	const lines = [headers.join(',')];
	for (const row of rows) {
		lines.push(headers.map(header => String(row[header] ?? '')).join(','));
	}
	return lines.join('\n');
}

function dataset(tableName: SalesDatasetPreview['tableName'], mode: SalesDatasetPreview['mode'], schema: SalesDatasetPreview['schema'], sampleRows: SalesDatasetPreview['sampleRows']): SalesDatasetPreview {
	return {
		tableName,
		mode,
		schema,
		sampleRows,
		csvPreview: toCsv(sampleRows),
	};
}

export class SyntheticDataAgent {
	readonly name = 'SyntheticDataAgent';

	async execute(): Promise<AgentResult<SyntheticDataResult>> {
		const datasets: SalesDatasetPreview[] = [
			dataset('Customer', 'ai-enriched', [
				{ name: 'CustomerId', type: 'string', description: 'Stable customer business key.' },
				{ name: 'CustomerName', type: 'string', description: 'Realistic customer or account name.' },
				{ name: 'Segment', type: 'string', description: 'AI-enriched customer segment.' },
				{ name: 'Region', type: 'string', description: 'Sales region for territory reporting.' },
				{ name: 'SignupDate', type: 'date', description: 'Customer acquisition date.' },
			], [
				{ CustomerId: 'CUST-1001', CustomerName: 'Northwind Market', Segment: 'Enterprise Retail', Region: 'North America', SignupDate: '2025-01-15' },
				{ CustomerId: 'CUST-1002', CustomerName: 'Contoso Health', Segment: 'Healthcare Growth', Region: 'Europe', SignupDate: '2025-02-03' },
				{ CustomerId: 'CUST-1003', CustomerName: 'Fabrikam Studio', Segment: 'Digital Native', Region: 'Asia Pacific', SignupDate: '2025-03-21' },
			]),
			dataset('Product', 'ai-enriched', [
				{ name: 'ProductId', type: 'string', description: 'Stable product business key.' },
				{ name: 'ProductName', type: 'string', description: 'Commercial product display name.' },
				{ name: 'Category', type: 'string', description: 'AI-enriched category grouping.' },
				{ name: 'UnitPrice', type: 'decimal', description: 'List price used for sample order generation.' },
			], [
				{ ProductId: 'PROD-2001', ProductName: 'Lakehouse Accelerator', Category: 'Data Platform', UnitPrice: 4800 },
				{ ProductId: 'PROD-2002', ProductName: 'Insight Studio Seat', Category: 'Analytics Software', UnitPrice: 1200 },
				{ ProductId: 'PROD-2003', ProductName: 'Pipeline Care Plan', Category: 'Managed Services', UnitPrice: 3500 },
			]),
			dataset('Orders', 'deterministic', [
				{ name: 'OrderId', type: 'string', description: 'Order header key.' },
				{ name: 'CustomerId', type: 'string', description: 'Customer foreign key.' },
				{ name: 'OrderDate', type: 'date', description: 'Order booking date.' },
				{ name: 'OrderStatus', type: 'string', description: 'Lifecycle status.' },
			], [
				{ OrderId: 'ORD-3001', CustomerId: 'CUST-1001', OrderDate: '2026-01-08', OrderStatus: 'Closed Won' },
				{ OrderId: 'ORD-3002', CustomerId: 'CUST-1002', OrderDate: '2026-01-22', OrderStatus: 'Closed Won' },
				{ OrderId: 'ORD-3003', CustomerId: 'CUST-1003', OrderDate: '2026-02-05', OrderStatus: 'Open' },
			]),
			dataset('Sales', 'deterministic', [
				{ name: 'SalesId', type: 'string', description: 'Order line key.' },
				{ name: 'OrderId', type: 'string', description: 'Order header foreign key.' },
				{ name: 'ProductId', type: 'string', description: 'Product foreign key.' },
				{ name: 'Quantity', type: 'integer', description: 'Units sold.' },
				{ name: 'Revenue', type: 'decimal', description: 'Extended sales revenue.' },
			], [
				{ SalesId: 'SALE-4001', OrderId: 'ORD-3001', ProductId: 'PROD-2001', Quantity: 2, Revenue: 9600 },
				{ SalesId: 'SALE-4002', OrderId: 'ORD-3002', ProductId: 'PROD-2002', Quantity: 8, Revenue: 9600 },
				{ SalesId: 'SALE-4003', OrderId: 'ORD-3003', ProductId: 'PROD-2003', Quantity: 1, Revenue: 3500 },
			]),
		];

		return {
			artifacts: datasets.map(item => ({
				id: uuid(),
				name: `${item.tableName}.csv preview`,
				type: 'csv-preview',
				agentName: this.name,
				summary: `${item.sampleRows.length} sample ${item.tableName} rows with ${item.schema.length} columns.`,
				details: item,
			})),
			output: {
				datasets,
				enrichmentValues: {
					customerSegments: ['Enterprise Retail', 'Healthcare Growth', 'Digital Native'],
					productCategories: ['Data Platform', 'Analytics Software', 'Managed Services'],
					salesRegions: ['North America', 'Europe', 'Asia Pacific'],
				},
			},
		};
	}
}

export class MetadataAgent {
	readonly name = 'MetadataAgent';

	async execute(): Promise<AgentResult<MetadataDraftPayload>> {
		const payload: MetadataDraftPayload = {
			mappings: [
				{ sourceTable: 'Customer.csv', targetTable: 'bronze_customer', primaryKey: 'CustomerId', loadType: 'incremental', incrementalStrategy: 'merge on CustomerId', watermarkColumn: 'SignupDate', description: 'Customer dimension landing and standardization.' },
				{ sourceTable: 'Product.csv', targetTable: 'bronze_product', primaryKey: 'ProductId', loadType: 'full', incrementalStrategy: 'replace snapshot', watermarkColumn: 'N/A', description: 'Small product reference table.' },
				{ sourceTable: 'Orders.csv', targetTable: 'bronze_orders', primaryKey: 'OrderId', loadType: 'incremental', incrementalStrategy: 'merge on OrderId', watermarkColumn: 'OrderDate', description: 'Order header ingestion with changed order state.' },
				{ sourceTable: 'Sales.csv', targetTable: 'bronze_sales', primaryKey: 'SalesId', loadType: 'incremental', incrementalStrategy: 'merge on SalesId', watermarkColumn: 'OrderDate', description: 'Order line sales facts for revenue analytics.' },
			],
			notes: [
				'Metadata is generated as a reviewable grid and is never applied automatically.',
				'Watermark choices favor deterministic demo columns from the generated datasets.',
			],
		};

		return {
			artifacts: [{
				id: uuid(),
				name: 'metadata-mappings.json',
				type: 'metadata-grid',
				agentName: this.name,
				summary: `${payload.mappings.length} source-to-target mappings with primary keys and load rules.`,
			}],
			draft: {
				draftId: uuid(),
				draftType: 'metadata-grid',
				approvalRequired: true,
				title: 'Review metadata mappings',
				agentName: this.name,
				status: 'pending',
				createdAt: now(),
				payload,
			},
		};
	}
}

export class DatabricksAgent {
	readonly name = 'DatabricksAgent';

	async execute(): Promise<AgentResult<DatabricksDraftPayload>> {
		const payload: DatabricksDraftPayload = {
			notebooks: [
				{ name: '01_bronze_ingestion.py', layer: 'bronze', language: 'python', source: '# Read CSV previews from volume and merge into bronze Delta tables\nfrom pyspark.sql import functions as F\n' },
				{ name: '02_silver_transform.py', layer: 'silver', language: 'python', source: '# Standardize keys, cast dates, and join order headers to sales lines\nfrom pyspark.sql import functions as F\n' },
				{ name: '03_gold_sales_aggregates.sql', layer: 'gold', language: 'sql', source: 'CREATE OR REPLACE TABLE gold_sales_monthly AS SELECT date_trunc(\'month\', OrderDate) AS Month, SUM(Revenue) AS Revenue FROM silver_sales GROUP BY 1;' },
			],
			deltaTables: [
				{ name: 'bronze_customer', layer: 'bronze', partitioning: 'none', purpose: 'Raw customer landing table.' },
				{ name: 'silver_sales', layer: 'silver', partitioning: 'OrderDate month', purpose: 'Clean sales fact joined to orders and products.' },
				{ name: 'gold_sales_monthly', layer: 'gold', partitioning: 'Month', purpose: 'Revenue and order trend aggregate.' },
			],
			jobDefinitions: [{
				name: 'lakepilot_sales_analytics_demo_job',
				tasks: ['bronze_ingestion', 'silver_transform', 'gold_aggregates'],
				schedule: 'Manual trigger for demo validation.',
			}],
			workflowDefinitions: [{
				name: 'LakePilot Sales Analytics Demo Workflow',
				sequence: ['Approve metadata-grid', 'Generate Databricks deployment-review', 'Manual deploy outside extension'],
				approvalGate: 'deployment-review must be approved before any deployment action is considered.',
			}],
			bundleYaml: 'bundle:\n  name: lakepilot-sales-demo\nresources:\n  jobs:\n    lakepilot_sales_analytics_demo_job:\n      name: lakepilot_sales_analytics_demo_job\n      tasks:\n        - task_key: bronze_ingestion\n          notebook_task:\n            notebook_path: ./notebooks/01_bronze_ingestion.py\n',
			deploymentPlan: [
				'Review generated notebooks and table names.',
				'Approve deployment-review draft.',
				'Export assets manually to a Databricks workspace or bundle repo.',
				'Run validation jobs manually; this extension does not deploy resources.',
			],
		};

		return {
			artifacts: [
				{ id: uuid(), name: 'databricks-notebook-templates', type: 'notebook-templates', agentName: this.name, summary: `${payload.notebooks.length} bronze/silver/gold notebook templates.` },
				{ id: uuid(), name: 'databricks.yml draft', type: 'bundle-draft', agentName: this.name, summary: 'Databricks Asset Bundle draft for review only.' },
			],
			draft: {
				draftId: uuid(),
				draftType: 'deployment-review',
				approvalRequired: true,
				title: 'Review Databricks deployment draft',
				agentName: this.name,
				status: 'pending',
				createdAt: now(),
				payload,
			},
		};
	}
}

export class PowerBIAgent {
	readonly name = 'PowerBIAgent';

	async execute(): Promise<AgentResult<PowerBIDraftPayload>> {
		const payload: PowerBIDraftPayload = {
			businessSummary: 'Sales analytics semantic model specification (demo).',
			formatPriority: ['TMDL', 'PBIP', 'Custom JSON'],
			dataConnection: {
				connectivityMode: 'DirectQuery',
				connector: 'Databricks',
				serverHostname: 'adb-0000000000000000.0.azuredatabricks.net',
				httpPath: '/sql/1.0/warehouses/<your-sql-warehouse-id>',
				catalog: 'main',
				schema: 'sales',
				table: 'sales',
				sqlEndpointQuery: 'SELECT * FROM main.sales.sales',
				powerQueryM: 'Source = Databricks.Catalogs("adb-0000000000000000.0.azuredatabricks.net", "/sql/1.0/warehouses/<your-sql-warehouse-id>", null)',
				notes: ['Demo connection specification only.'],
			},
			semanticModel: {
				tables: [
					{ name: 'Customer', columns: [
						{ name: 'CustomerId', dataType: 'string', businessMeaning: 'Customer key.' },
						{ name: 'CustomerName', dataType: 'string', businessMeaning: 'Customer display name.' },
						{ name: 'Segment', dataType: 'string', businessMeaning: 'Customer segment.' },
						{ name: 'Region', dataType: 'string', businessMeaning: 'Sales region.' },
					] },
					{ name: 'Product', columns: [
						{ name: 'ProductId', dataType: 'string', businessMeaning: 'Product key.' },
						{ name: 'ProductName', dataType: 'string', businessMeaning: 'Product display name.' },
						{ name: 'Category', dataType: 'string', businessMeaning: 'Product category.' },
						{ name: 'UnitPrice', dataType: 'decimal', businessMeaning: 'List price per unit.' },
					] },
					{ name: 'Orders', columns: [
						{ name: 'OrderId', dataType: 'string', businessMeaning: 'Order key.' },
						{ name: 'CustomerId', dataType: 'string', businessMeaning: 'Customer foreign key.' },
						{ name: 'OrderDate', dataType: 'dateTime', businessMeaning: 'Order date.' },
						{ name: 'OrderStatus', dataType: 'string', businessMeaning: 'Order status.' },
					] },
					{ name: 'Sales', columns: [
						{ name: 'SalesId', dataType: 'string', businessMeaning: 'Sales line key.' },
						{ name: 'OrderId', dataType: 'string', businessMeaning: 'Order foreign key.' },
						{ name: 'ProductId', dataType: 'string', businessMeaning: 'Product foreign key.' },
						{ name: 'Quantity', dataType: 'int64', businessMeaning: 'Units sold.' },
						{ name: 'Revenue', dataType: 'decimal', businessMeaning: 'Line revenue.' },
					] },
				],
				relationships: [
					{ from: 'Customer[CustomerId]', to: 'Orders[CustomerId]', cardinality: 'one-to-many' },
					{ from: 'Orders[OrderId]', to: 'Sales[OrderId]', cardinality: 'one-to-many' },
					{ from: 'Product[ProductId]', to: 'Sales[ProductId]', cardinality: 'one-to-many' },
				],
				measures: [
					{ name: 'Total Revenue', expression: 'SUM(Sales[Revenue])', description: 'Primary revenue KPI.' },
					{ name: 'Total Orders', expression: 'COUNTROWS(Orders)', description: 'Total order count KPI.' },
					{ name: 'Average Order Value', expression: 'DIVIDE([Total Revenue], [Total Orders])', description: 'Revenue per order.' },
				],
				tmdl: 'measure Sales[Total Revenue] = SUM(Sales[Revenue])\nmeasure Orders[Total Orders] = COUNTROWS(Orders)\nrelationship Customer[CustomerId] -> Orders[CustomerId]\nrelationship Orders[OrderId] -> Sales[OrderId]\nrelationship Product[ProductId] -> Sales[ProductId]',
			},
			visualPlan: [
				{ name: 'Revenue KPI', type: 'Revenue KPI', fields: ['Sales[Total Revenue]'], intent: 'Executive total revenue tile.' },
				{ name: 'Orders KPI', type: 'Orders KPI', fields: ['Orders[Total Orders]'], intent: 'Order volume tile.' },
				{ name: 'Monthly Revenue Trend', type: 'Monthly Trend', fields: ['Orders[OrderDate]', 'Sales[Total Revenue]'], intent: 'Trend revenue by month.' },
				{ name: 'Top Customers', type: 'Top Customers', fields: ['Customer[CustomerName]', 'Sales[Total Revenue]'], intent: 'Rank customers by revenue contribution.' },
				{ name: 'Product Performance', type: 'Product Performance', fields: ['Product[Category]', 'Sales[Total Revenue]', 'Sales[Quantity]'], intent: 'Compare product category revenue and units.' },
			],
			reportPages: [
				{ name: 'Executive Overview', businessQuestion: 'How is revenue trending?', visuals: ['Revenue KPI', 'Orders KPI', 'Monthly Revenue Trend'] },
				{ name: 'Customer & Product', businessQuestion: 'Who and what drives revenue?', visuals: ['Top Customers', 'Product Performance'] },
			],
			publishingRules: [
				'Never mutate Power BI reports directly from this demo.',
				'semantic-model-review approval is required before publishing is considered.',
				'Generated output is a specification, not a deployed report.',
			],
		};

		return {
			artifacts: [
				{ id: uuid(), name: 'sales-semantic-model.tmdl', type: 'semantic-model-spec', agentName: this.name, summary: `${payload.semanticModel.tables.length} tables, ${payload.semanticModel.relationships.length} relationships, ${payload.semanticModel.measures.length} measures.` },
				{ id: uuid(), name: 'sales-report-visual-plan.json', type: 'visual-plan', agentName: this.name, summary: `${payload.visualPlan.length} visual specifications for revenue analytics.` },
			],
			draft: {
				draftId: uuid(),
				draftType: 'semantic-model-review',
				approvalRequired: true,
				title: 'Review Power BI semantic model and visual plan',
				agentName: this.name,
				status: 'pending',
				createdAt: now(),
				payload,
			},
		};
	}
}
