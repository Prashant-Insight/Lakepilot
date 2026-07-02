# LakePilot Adaptive Orchestration Demo

Clean-slate VS Code extension proof of concept for a Databricks-first LakePilot assistant.

This version does not run every specialist agent every time. It first establishes a Databricks workspace context, asks what the user needs, suggests common request shapes, builds an adaptive plan, and then invokes only the specialist agents selected by that plan.

## Entrypoints

- Run `LakePilot: Plan With Databricks Workspace` to select a workspace, describe the task, and review an adaptive plan only.
- Run `LakePilot: Work With Databricks Workspace` to select a workspace, approve the plan, and generate request-specific drafts.
- In VS Code Chat, use `@lakepilot /plan <request>` or `@lakepilot /work <request>`. `@lakepilot /orchestrate` remains an alias for `/work`.

## Workspace Selection

LakePilot discovers Databricks workspaces from:

- `DATABRICKS_HOST`
- `~/.databrickscfg` profiles
- Manual workspace URL entry

The selected workspace is stored in workflow state and shown in the Draft Review UI. The extension still does not mutate Databricks resources automatically; it drafts folders, notebooks, jobs, and connection plans for review.

## Adaptive Routing

The Master Planner infers capabilities from the prompt:

- `BusinessUnderstandingAgent`: business questions, field meanings, cleaning operations, and report visual intent.
- `ExternalConnectionAgent`: GitHub, API, database, storage, or other connection draft plans.
- `DatabricksAgent`: workspace folder and parameterized notebook drafts for JSON/CSV ingestion, cleaning, and Delta output.
- `JobPipelineAgent`: Databricks job pipeline drafts when the prompt asks for jobs, workflows, schedules, or tasks.
- `MetadataAgent`: metadata grids only when the prompt asks for mappings, keys, watermarks, incremental strategy, or governance metadata.
- `SyntheticDataAgent`: synthetic data only when the prompt asks for synthetic, sample, fake, or demo data.
- `PowerBIAgent`: semantic model and report specs when the prompt asks for Power BI, semantic models, dashboards, visuals, measures, or report output.

Example: a prompt asking for a clean report on JSON data in GitHub selects business understanding, external connection, Databricks notebook drafts, and Power BI/report drafts. It skips metadata and synthetic data unless the prompt asks for them.

## Approval Gates

The workflow pauses in the Draft Review UI for approval-required drafts:

- `plan-review`: confirms workspace, intent, selected agents, skipped agents, and suggestions.
- `business-report-review`: reviews business understanding and report plan.
- `external-connection-review`: reviews connection requirements and validation steps.
- `metadata-grid`: required before metadata changes are considered.
- `deployment-review`: required before Databricks workspace assets are created manually.
- `semantic-model-review`: required before Power BI publishing is considered.

Rejecting any draft stops the workflow and records the rejection in workflow warnings.

## Draft Review UI

The custom webview renders:

- Selected Databricks workspace and interpreted intent.
- Progress tracking for the adaptive plan and selected specialist agents.
- Structured plan, report, connection, metadata, notebook/job, and semantic model drafts.
- Approve/reject actions that send approval signals back to the orchestration engine.

## Development

```bash
npm install
npm run compile
npm test
```

Use the generated VS Code launch configuration to open an Extension Development Host and run the command or chat participant.
