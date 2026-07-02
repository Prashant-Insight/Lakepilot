# LakePilot Autonomous Data Engineering Agent Platform

## Vision

Build LakePilot as an AI-powered Data Engineering orchestration platform inside VS Code using the AI Extensibility framework.

LakePilot should act as an autonomous Data Engineering Architect capable of transforming a raw business request into a complete analytics solution while keeping humans in control through approval-driven workflows.

The system should leverage VS Code AI Extensibility, Agent Mode, Tools, MCP integrations, and custom Draft UI experiences rather than rebuilding those capabilities from scratch.

---

# End Goal

A user should be able to provide a data source and a business objective.

Example:

"Connect to my SQL database, analyze the data, build a medallion architecture pipeline, create curated business KPIs, and generate a Power BI report."

LakePilot should then autonomously plan, execute, validate, and propose artifacts while requesting human approval at critical points.

---

# User Experience

## Example Request

Create a sales analytics solution from my SQL database.

Connection details should be collected securely through a UI form rather than chat messages.

Required inputs:

* SQL Server hostname
* Database name
* Username
* Password

Passwords and secrets must never be exposed to LLM context.

Secrets should remain in secure storage and only be used by tools.

---

# High-Level Workflow

```text
User Request
      ↓
LakePilot Master Agent
      ↓
Create Execution Plan
      ↓

Discover Data
      ↓

Generate Metadata
      ↓

Generate Medallion Architecture
      ↓

Generate Databricks Assets
      ↓

Validate Assets
      ↓

Deploy Draft
      ↓

Human Approval
      ↓

Execute Pipeline
      ↓

Monitor Execution
      ↓

Detect Failures
      ↓

Root Cause Analysis
      ↓

Repair Proposal
      ↓

Approval
      ↓

Re-Execute
      ↓

Create Business Layer
      ↓

Generate KPIs
      ↓

Generate Semantic Model
      ↓

Generate Power BI Report
      ↓

Human Review
      ↓

Final Summary
```

---

# Agent Architecture

## Master Agent

Responsibilities:

* Understand business objective
* Create execution plan
* Route work
* Maintain workflow state
* Coordinate specialists
* Handle approvals
* Produce final summary

The Master Agent never performs specialist work.

---

## Specialist Agents

### Connection Agent

Responsibilities:

* Collect credentials via UI
* Store secrets securely
* Validate connectivity
* Prevent credentials entering LLM prompts

---

### Data Discovery Agent

Responsibilities:

* Discover schemas
* Discover tables
* Discover relationships
* Profile source data
* Generate source inventory

Outputs:

* Data catalog
* Relationship graph
* Data quality observations

---

### Metadata Agent

Responsibilities:

* Generate metadata mappings
* Generate medallion architecture mappings
* Define Bronze, Silver, Gold structures
* Generate lineage definitions

Outputs:

* Metadata Draft UI

Approval Required

---

### Databricks Engineering Agent

Responsibilities:

Generate:

* Notebooks
* Delta tables
* Unity Catalog assets
* Workflows
* Databricks Asset Bundles

The agent should produce executable artifacts.

Deployment requires approval.

---

### Validation Agent

Responsibilities:

* Execute validation checks
* Verify schemas
* Verify row counts
* Verify constraints
* Verify data quality

Outputs:

* Validation report

---

### Self-Healing Agent

Responsibilities:

* Analyze failures
* Explain root cause
* Generate repair proposal
* Suggest notebook modifications
* Suggest workflow corrections

No automatic fixes.

Approval required.

---

### KPI Agent

Responsibilities:

Understand business data.

Generate:

* KPIs
* Business metrics
* Aggregations
* Executive measures

Examples:

* Revenue
* Profit
* Customer Retention
* Average Order Value
* Sales Growth

---

### Power BI Agent

Responsibilities:

Generate:

* Semantic model
* Relationships
* Measures
* TMDL definitions
* PBIP structure
* PBIR visual templates

Priority:

1. Power BI Modeling MCP
2. TMDL
3. PBIP

Never mutate reports directly.

Always generate structured artifacts.

Approval required.

---

# Human In The Loop

Every critical operation must generate a Draft.

Examples:

* Metadata Changes
* Pipeline Design
* Databricks Deployment
* Semantic Model Publishing
* Report Publishing
* Auto-Fix Proposals

The user must approve before execution continues.

---

# Draft UI Framework

Drafts should be rendered through specialized UI experiences.

Supported Draft Types:

* Metadata Grid
* Deployment Review
* Notebook Review
* Validation Report
* KPI Review
* Semantic Model Review
* Report Review
* Fix Proposal
* Final Approval

The LLM should never generate UI code.

The LLM generates structured Draft payloads.

The frontend renders approved templates.

---

# Security Model

Secrets must never enter prompt context.

Connection credentials should:

* Be collected through UI
* Be stored securely
* Be injected only into execution tools

The LLM should know that a connection exists but should never receive passwords, tokens, or secrets.

---

# Error Recovery

If a notebook fails:

1. Collect logs
2. Analyze failure
3. Generate explanation
4. Generate repair proposal
5. Request approval
6. Apply fix
7. Re-run validation

All repair actions require approval.

---

# Power BI Deliverables

Generate:

## Semantic Model

* Tables
* Columns
* Relationships
* Measures
* Hierarchies

## KPI Layer

* Revenue
* Orders
* Customers
* Trend Metrics

## Visual Plan

Generate PBIR specifications for:

* Executive KPI dashboard
* Revenue trend
* Top customers
* Product analysis
* Regional performance

---

# Success Criteria

A user can:

1. Connect to a SQL database securely.
2. Generate a complete medallion architecture.
3. Generate Databricks assets.
4. Review and approve generated artifacts.
5. Execute pipelines.
6. Recover from failures.
7. Generate business KPIs.
8. Generate Power BI semantic models.
9. Generate PBIR report templates.
10. Receive a complete implementation summary.

All critical actions must be approval-driven.

The entire workflow should feel like working with an autonomous Data Engineering team rather than a single chat assistant.
