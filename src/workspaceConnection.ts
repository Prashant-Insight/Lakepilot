import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { DatabricksWorkspaceConnection, WorkspaceConnectionSource } from './domain';

interface WorkspaceCandidate {
	workspaceName: string;
	host: string;
	source: WorkspaceConnectionSource;
	profileName?: string;
}

export class WorkspaceConnectionService {
	async selectWorkspace(): Promise<DatabricksWorkspaceConnection | undefined> {
		const candidates = this.discoverCandidates();
		const quickPickItems: Array<vscode.QuickPickItem & { candidate?: WorkspaceCandidate; manual?: boolean }> = candidates.map(candidate => ({
			label: candidate.workspaceName,
			description: candidate.host,
			detail: candidate.profileName ? `Databricks profile: ${candidate.profileName}` : `Source: ${candidate.source}`,
			candidate,
		}));

		quickPickItems.push({
			label: 'Enter Databricks workspace manually',
			description: 'Use a workspace URL that is not in local config',
			manual: true,
		});

		const selected = await vscode.window.showQuickPick(quickPickItems, {
			placeHolder: 'Select the Databricks workspace LakePilot should plan against',
			ignoreFocusOut: true,
		});

		if (!selected) {
			return undefined;
		}

		if (selected.manual) {
			return this.promptManualWorkspace();
		}

		if (!selected.candidate) {
			return undefined;
		}

		return this.toConnection(selected.candidate);
	}

	createTestWorkspace(name = 'Unit Test Workspace'): DatabricksWorkspaceConnection {
		return {
			workspaceId: 'test-workspace',
			workspaceName: name,
			host: 'https://example.cloud.databricks.com',
			source: 'test',
			selectedAt: new Date().toISOString(),
		};
	}

	discoverCandidates(): WorkspaceCandidate[] {
		const candidates: WorkspaceCandidate[] = [];
		const envHost = process.env.DATABRICKS_HOST?.trim();
		if (envHost) {
			candidates.push({
				workspaceName: this.nameFromHost(envHost),
				host: envHost,
				source: 'environment',
			});
		}

		for (const profile of this.readDatabricksConfig()) {
			if (profile.host) {
				candidates.push({
					workspaceName: `${profile.name} (${this.nameFromHost(profile.host)})`,
					host: profile.host,
					source: 'databricks-cli',
					profileName: profile.name,
				});
			}
		}

		return this.dedupe(candidates);
	}

	private async promptManualWorkspace(): Promise<DatabricksWorkspaceConnection | undefined> {
		const host = await vscode.window.showInputBox({
			prompt: 'Enter Databricks workspace URL',
			placeHolder: 'https://adb-xxxxxxxxxxxxxxxx.x.azuredatabricks.net',
			ignoreFocusOut: true,
			validateInput: value => value.trim().startsWith('https://') ? undefined : 'Enter a full https:// workspace URL.',
		});

		if (!host) {
			return undefined;
		}

		const workspaceName = await vscode.window.showInputBox({
			prompt: 'Name this workspace selection',
			value: this.nameFromHost(host),
			ignoreFocusOut: true,
		});

		return this.toConnection({
			workspaceName: workspaceName?.trim() || this.nameFromHost(host),
			host: host.trim(),
			source: 'manual',
		});
	}

	private toConnection(candidate: WorkspaceCandidate): DatabricksWorkspaceConnection {
		return {
			workspaceId: candidate.profileName ?? candidate.host,
			workspaceName: candidate.workspaceName,
			host: candidate.host,
			source: candidate.source,
			profileName: candidate.profileName,
			selectedAt: new Date().toISOString(),
		};
	}

	private readDatabricksConfig(): Array<{ name: string; host?: string }> {
		const configPath = path.join(os.homedir(), '.databrickscfg');
		if (!fs.existsSync(configPath)) {
			return [];
		}

		const profiles: Array<{ name: string; host?: string }> = [];
		let currentProfile: { name: string; host?: string } | undefined;
		const content = fs.readFileSync(configPath, 'utf8');
		for (const rawLine of content.split(/\r?\n/)) {
			const line = rawLine.trim();
			if (!line || line.startsWith('#')) {
				continue;
			}
			const profileMatch = /^\[(.+)]$/.exec(line);
			if (profileMatch) {
				currentProfile = { name: profileMatch[1] };
				profiles.push(currentProfile);
				continue;
			}
			if (!currentProfile) {
				continue;
			}
			const [key, ...valueParts] = line.split('=');
			if (key?.trim() === 'host') {
				currentProfile.host = valueParts.join('=').trim();
			}
		}

		return profiles;
	}

	private dedupe(candidates: WorkspaceCandidate[]) {
		const seen = new Set<string>();
		const result: WorkspaceCandidate[] = [];
		for (const candidate of candidates) {
			const key = `${candidate.profileName ?? ''}|${candidate.host}`;
			if (seen.has(key)) {
				continue;
			}
			seen.add(key);
			result.push(candidate);
		}
		return result;
	}

	private nameFromHost(host: string) {
		try {
			return new URL(host).hostname.replace(/\.azuredatabricks\.net$|\.cloud\.databricks\.com$/i, '');
		} catch {
			return host;
		}
	}
}
