import { exec } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';
import { promisify } from 'util';
import * as vscode from 'vscode';
import {
	ApplyResult,
	Draft,
	NotebookDraftPayload,
	PowerBIDraftPayload,
	WorkflowState,
} from './domain';

const execAsync = promisify(exec);

const DEPLOYABLE_DRAFT_TYPES = new Set([
	'deployment-review',
	'semantic-model-review',
	'external-connection-review',
	'metadata-grid',
]);

interface PlannedFile {
	relativePath: string;
	contents: string;
}

interface DeploymentBlueprint {
	target: string;
	files: PlannedFile[];
	commands: string[];
	/** CLI command that actually performs the deploy when auto-apply is enabled. */
	deployCommand?: string;
}

/**
 * Backend deployment agent. Turns an approved draft into real, on-disk Databricks
 * Asset Bundle / Power BI Project (PBIP) artifacts and, when the user opts in,
 * runs the Databricks CLI to deploy them.
 */
export class DeploymentService {
	static isDeployable(draft: Draft): boolean {
		return DEPLOYABLE_DRAFT_TYPES.has(draft.draftType);
	}

	async apply(draft: Draft, state: WorkflowState): Promise<ApplyResult> {
		const logs: string[] = [];
		const completedAt = () => new Date().toISOString();

		const root = this.resolveOutputRoot();
		if (!root) {
			return {
				status: 'failed',
				target: draft.title,
				outputFolder: '',
				writtenFiles: [],
				commands: [],
				logs: ['Open a folder/workspace in VS Code before applying a draft so generated assets have a home.'],
				completedAt: completedAt(),
			};
		}

		let blueprint: DeploymentBlueprint;
		try {
			blueprint = this.buildBlueprint(draft, state, root);
		} catch (error) {
			return {
				status: 'failed',
				target: draft.title,
				outputFolder: root,
				writtenFiles: [],
				commands: [],
				logs: [`Could not build a deployment blueprint: ${error instanceof Error ? error.message : String(error)}`],
				completedAt: completedAt(),
			};
		}

		const writtenFiles: string[] = [];
		try {
			for (const file of blueprint.files) {
				const absolute = path.join(root, file.relativePath);
				await fs.mkdir(path.dirname(absolute), { recursive: true });
				await fs.writeFile(absolute, file.contents, 'utf8');
				writtenFiles.push(file.relativePath);
			}
			logs.push(`Wrote ${writtenFiles.length} deployment asset(s) under ${blueprint.target}.`);
		} catch (error) {
			return {
				status: 'failed',
				target: blueprint.target,
				outputFolder: root,
				writtenFiles,
				commands: blueprint.commands,
				logs: [...logs, `Failed while writing assets: ${error instanceof Error ? error.message : String(error)}`],
				completedAt: completedAt(),
			};
		}

		const config = vscode.workspace.getConfiguration('lakepilot');
		const autoApply = config.get<boolean>('deployment.autoApply', false);

		if (!autoApply || !blueprint.deployCommand) {
			logs.push('Auto-apply is off (lakepilot.deployment.autoApply). Assets are staged on disk; run the listed commands to deploy.');
			return {
				status: 'simulated',
				target: blueprint.target,
				outputFolder: root,
				writtenFiles,
				commands: blueprint.commands,
				logs,
				completedAt: completedAt(),
			};
		}

		const cliAvailable = await this.isDatabricksCliAvailable();
		if (!cliAvailable) {
			logs.push('lakepilot.deployment.autoApply is on but the Databricks CLI was not found on PATH. Assets staged only.');
			return {
				status: 'simulated',
				target: blueprint.target,
				outputFolder: root,
				writtenFiles,
				commands: blueprint.commands,
				logs,
				completedAt: completedAt(),
			};
		}

		const bundleDir = path.join(root, blueprint.target);
		try {
			logs.push(`Running: ${blueprint.deployCommand}`);
			const { stdout, stderr } = await execAsync(blueprint.deployCommand, { cwd: bundleDir });
			if (stdout.trim()) {
				logs.push(stdout.trim());
			}
			if (stderr.trim()) {
				logs.push(stderr.trim());
			}
			return {
				status: 'applied',
				target: blueprint.target,
				outputFolder: root,
				writtenFiles,
				commands: blueprint.commands,
				logs,
				completedAt: completedAt(),
			};
		} catch (error) {
			logs.push(`Databricks CLI deploy failed: ${error instanceof Error ? error.message : String(error)}`);
			return {
				status: 'failed',
				target: blueprint.target,
				outputFolder: root,
				writtenFiles,
				commands: blueprint.commands,
				logs,
				completedAt: completedAt(),
			};
		}
	}

	private resolveOutputRoot(): string | undefined {
		const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		if (!folder) {
			return undefined;
		}
		const config = vscode.workspace.getConfiguration('lakepilot');
		const sub = config.get<string>('deployment.outputFolder', '.lakepilot/deploy');
		return path.join(folder, sub);
	}

	private buildBlueprint(draft: Draft, state: WorkflowState, _root: string): DeploymentBlueprint {
		const scenario = slug(state.intent?.scenario ?? state.request ?? 'lakepilot');
		switch (draft.draftType) {
			case 'deployment-review':
				return this.buildDatabricksBlueprint(draft, state, scenario);
			case 'semantic-model-review':
				return this.buildPowerBiBlueprint(draft, scenario);
			case 'external-connection-review':
				return this.buildConnectionBlueprint(draft, scenario);
			case 'metadata-grid':
				return this.buildMetadataBlueprint(draft, scenario);
			default:
				throw new Error(`Draft type ${draft.draftType} is not deployable.`);
		}
	}

	private buildDatabricksBlueprint(draft: Draft, state: WorkflowState, scenario: string): DeploymentBlueprint {
		const target = path.join('databricks', scenario);
		const payload = draft.payload as Partial<NotebookDraftPayload> & { jobJson?: unknown; name?: string };
		const files: PlannedFile[] = [];
		const host = state.workspace?.host ?? 'https://adb-0000000000000000.0.azuredatabricks.net';

		if (payload.notebooks?.length) {
			for (const notebook of payload.notebooks) {
				files.push({ relativePath: path.join(target, 'src', notebook.name), contents: notebook.source });
			}
			files.push({
				relativePath: path.join(target, 'databricks.yml'),
				contents: this.bundleYaml(scenario, host, payload.notebooks.map(nb => nb.name)),
			});
			files.push({
				relativePath: path.join(target, 'README.md'),
				contents: [
					`# LakePilot bundle: ${scenario}`,
					'',
					'Generated by the LakePilot deployment agent from an approved draft.',
					'',
					'## Deploy',
					'```bash',
					'databricks bundle validate',
					'databricks bundle deploy',
					'```',
					'',
					'## Run',
					'```bash',
					`databricks bundle run ${scenario}_job`,
					'```',
				].join('\n'),
			});
		}

		if (payload.jobJson) {
			files.push({
				relativePath: path.join(target, 'resources', `${payload.name ?? scenario}.job.json`),
				contents: JSON.stringify(payload.jobJson, null, 2),
			});
		}

		if (!files.length) {
			files.push({
				relativePath: path.join(target, 'draft.json'),
				contents: JSON.stringify(draft.payload, null, 2),
			});
		}

		return {
			target,
			files,
			commands: [
				`cd ${target}`,
				'databricks bundle validate',
				'databricks bundle deploy',
				`databricks bundle run ${scenario}_job`,
			],
			deployCommand: 'databricks bundle deploy',
		};
	}

	private buildPowerBiBlueprint(draft: Draft, scenario: string): DeploymentBlueprint {
		const payload = draft.payload as PowerBIDraftPayload;
		const modelDir = path.join('powerbi', `${scenario}.SemanticModel`, 'definition');
		const files: PlannedFile[] = [
			{ relativePath: path.join(modelDir, 'model.tmdl'), contents: payload.semanticModel.tmdl },
			{ relativePath: path.join(modelDir, 'expressions.tmdl'), contents: this.expressionsTmdl(payload) },
			{
				relativePath: path.join('powerbi', `${scenario}.pbip`),
				contents: JSON.stringify({ version: '1.0', artifacts: [{ report: { path: `${scenario}.Report` } }], settings: { enableAutoRecovery: true } }, null, 2),
			},
			{
				relativePath: path.join('powerbi', `${scenario}.Report`, 'report.json'),
				contents: JSON.stringify(this.reportJson(payload), null, 2),
			},
			{
				relativePath: path.join('powerbi', `${scenario}.connection.md`),
				contents: this.connectionDoc(payload),
			},
		];

		return {
			target: path.join('powerbi'),
			files,
			commands: [
				'# Open the generated .pbip in Power BI Desktop to validate the Databricks SQL endpoint connection.',
				'# Or publish with the Fabric/Power BI REST API or pbi-tools:',
				`pbi-tools deploy ${scenario}.pbip`,
			],
		};
	}

	private buildConnectionBlueprint(draft: Draft, scenario: string): DeploymentBlueprint {
		const target = path.join('connections');
		return {
			target,
			files: [
				{ relativePath: path.join(target, `${scenario}.connection.json`), contents: JSON.stringify(draft.payload, null, 2) },
				{
					relativePath: path.join(target, `${scenario}.setup.sh`),
					contents: [
						'#!/usr/bin/env bash',
						'set -euo pipefail',
						'# Create a Databricks secret scope and store the source credential.',
						`databricks secrets create-scope ${scenario}_scope || true`,
						`# databricks secrets put-secret ${scenario}_scope source_token`,
					].join('\n'),
				},
			],
			commands: [`bash ${path.join(target, `${scenario}.setup.sh`)}`],
		};
	}

	private buildMetadataBlueprint(draft: Draft, scenario: string): DeploymentBlueprint {
		const target = path.join('metadata');
		return {
			target,
			files: [{ relativePath: path.join(target, `${scenario}.metadata.json`), contents: JSON.stringify(draft.payload, null, 2) }],
			commands: ['# Load the metadata JSON into your control table or config store.'],
		};
	}

	private bundleYaml(scenario: string, host: string, notebookNames: string[]): string {
		const tasks = notebookNames.map((name, index) => {
			const taskKey = slug(name.replace(/\.[^.]+$/, ''));
			const dependsOn = index === 0 ? '' : `\n        depends_on:\n          - task_key: ${slug(notebookNames[index - 1].replace(/\.[^.]+$/, ''))}`;
			return `      - task_key: ${taskKey}${dependsOn}\n        notebook_task:\n          notebook_path: ./src/${name}`;
		}).join('\n');

		return [
			`bundle:`,
			`  name: ${scenario}`,
			'',
			'targets:',
			'  dev:',
			'    mode: development',
			'    default: true',
			'    workspace:',
			`      host: ${host}`,
			'',
			'resources:',
			'  jobs:',
			`    ${scenario}_job:`,
			`      name: ${scenario}_job`,
			'      tasks:',
			tasks,
			'',
		].join('\n');
	}

	private expressionsTmdl(payload: PowerBIDraftPayload): string {
		return [
			'expression DatabricksSource =',
			'    let',
			payload.dataConnection.powerQueryM.split('\n').map(line => `        ${line}`).join('\n'),
			'    in',
			'        Source',
			'    lineageTag: lakepilot-databricks-sql-endpoint',
		].join('\n');
	}

	private connectionDoc(payload: PowerBIDraftPayload): string {
		const conn = payload.dataConnection;
		return [
			'# Databricks SQL endpoint connection',
			'',
			`- Connectivity: **${conn.connectivityMode}** via the **${conn.connector}** connector`,
			`- Server hostname: \`${conn.serverHostname}\``,
			`- HTTP path (SQL warehouse): \`${conn.httpPath}\``,
			`- Source table: \`${conn.catalog}.${conn.schema}.${conn.table}\``,
			'',
			'## SQL endpoint query',
			'```sql',
			conn.sqlEndpointQuery,
			'```',
			'',
			'## Power Query (M)',
			'```m',
			conn.powerQueryM,
			'```',
			'',
			'## Notes',
			...conn.notes.map(note => `- ${note}`),
		].join('\n');
	}

	private reportJson(payload: PowerBIDraftPayload) {
		return {
			name: 'LakePilot Report',
			pages: payload.reportPages.map(page => ({
				name: page.name,
				businessQuestion: page.businessQuestion,
				visuals: page.visuals,
			})),
			visuals: payload.visualPlan,
		};
	}

	private async isDatabricksCliAvailable(): Promise<boolean> {
		try {
			await execAsync('databricks --version');
			return true;
		} catch {
			return false;
		}
	}
}

function slug(value: string): string {
	return value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'lakepilot_task';
}
