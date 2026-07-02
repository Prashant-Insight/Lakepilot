import { randomUUID } from 'crypto';
import * as vscode from 'vscode';
import { SqlConnectionSummary } from './domain';

const SQL_SOURCE_PATTERN = /sql server|sql database|mssql|on[- ]?prem(ises)? sql|connect to (my |a |the )?sql|sql instance/i;

/**
 * Collects SQL Server connection details through native VS Code UI input boxes (never chat)
 * and stores the password exclusively in VS Code Secret Storage. Only a sanitized summary
 * (hostname, database, username, and a secret reference) ever enters workflow state, so
 * credentials are never exposed to the LLM or written to disk.
 */
export class SqlConnectionService {
	constructor(private readonly context: vscode.ExtensionContext) {}

	/** True when the request text implies a SQL Server/database data source. */
	needsConnection(request: string): boolean {
		return SQL_SOURCE_PATTERN.test(request);
	}

	/** Detects the need for a connection and, if confirmed by the user, collects it via UI. */
	async maybeCollectConnection(request: string): Promise<SqlConnectionSummary | undefined> {
		if (!this.needsConnection(request)) {
			return undefined;
		}

		const choice = await vscode.window.showInformationMessage(
			'LakePilot detected a SQL database request. Provide the connection details securely through VS Code input boxes (never through chat)?',
			'Provide Connection',
			'Skip'
		);
		if (choice !== 'Provide Connection') {
			return undefined;
		}

		return this.collectConnection();
	}

	/** Runs the multi-step secure connection form. Returns undefined if cancelled at any step. */
	async collectConnection(): Promise<SqlConnectionSummary | undefined> {
		const hostname = await vscode.window.showInputBox({
			title: 'LakePilot: Connect to SQL Database (1/4)',
			prompt: 'SQL Server hostname',
			placeHolder: 'myserver.database.windows.net',
			ignoreFocusOut: true,
			validateInput: value => value.trim() ? undefined : 'Hostname is required.',
		});
		if (!hostname) {
			return undefined;
		}

		const database = await vscode.window.showInputBox({
			title: 'LakePilot: Connect to SQL Database (2/4)',
			prompt: 'Database name',
			placeHolder: 'SalesDb',
			ignoreFocusOut: true,
			validateInput: value => value.trim() ? undefined : 'Database name is required.',
		});
		if (!database) {
			return undefined;
		}

		const username = await vscode.window.showInputBox({
			title: 'LakePilot: Connect to SQL Database (3/4)',
			prompt: 'Username',
			ignoreFocusOut: true,
			validateInput: value => value.trim() ? undefined : 'Username is required.',
		});
		if (!username) {
			return undefined;
		}

		const password = await vscode.window.showInputBox({
			title: 'LakePilot: Connect to SQL Database (4/4)',
			prompt: 'Password (stored in VS Code Secret Storage; never sent to the LLM or written to disk)',
			password: true,
			ignoreFocusOut: true,
			validateInput: value => value ? undefined : 'Password is required.',
		});
		if (!password) {
			return undefined;
		}

		const connectionId = randomUUID();
		const secretRef = `lakepilot.sqlConnection.${connectionId}`;
		await this.context.secrets.store(secretRef, password);

		return {
			connectionId,
			hostname: hostname.trim(),
			database: database.trim(),
			username: username.trim(),
			secretRef,
			validated: Boolean(hostname.trim() && database.trim()),
			collectedAt: new Date().toISOString(),
		};
	}
}
