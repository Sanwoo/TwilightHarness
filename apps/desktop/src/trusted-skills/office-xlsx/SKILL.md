---
name: office-xlsx
description: Create, edit, and verify Excel (.xlsx) workbooks with preserved sheets, types, formatting, formulas, and requested calculated results.
metadata:
  version: "1.0.0"
---

# Excel workbooks

Use this skill for new XLSX workbooks or targeted changes to existing ones. Use the authorized workspace, `bash` or `pwsh`, and `present`; this skill grants no additional permissions. Keep scripts and outputs in the workspace and save a new output unless the user explicitly requests an in-place edit. Leave the source unchanged. Name scripts for their task, such as `edit_workbook.py`, not `openpyxl.py`, `pandas.py`, or `inspect.py`.

## Locate the bundled runtime

This application's process host prepares and verifies B10 resources before running Shell and puts its pinned Node first on PATH. There is no `load_workspace_dependencies` tool in this carrier. Run the following with the authorized Shell to obtain the absolute bundled paths (the same command works in Bash and PowerShell):

```sh
node -e 'const p = require("node:path"); const fs = require("node:fs"); const dependencies = p.resolve(p.dirname(process.execPath), "../.."); const paths = { node: process.execPath, python: p.join(dependencies, "python", ...(process.platform === "win32" ? ["python.exe"] : ["bin", "python3.12"])), cli: p.join(dependencies, "office/node_modules/@deepseek-ai/libreoffice-kit/lib/cli.js") }; for (const path of Object.values(paths)) fs.accessSync(path); console.log(JSON.stringify(paths));'
```

Use the returned Python path with `-I -B` for workspace scripts. In Bash invoke `"<python>" -I -B "edit_workbook.py"`; in PowerShell use `& "<python>" -I -B "edit_workbook.py"`. B10 pins openpyxl 3.1.5, XlsxWriter 3.2.9 and pandas 3.0.1. Do not install libraries, search for a system interpreter, or modify runtime resources. If preparation or path resolution fails, report that failure and preserve existing work.

## Create or edit

For an existing workbook, use `openpyxl.load_workbook(source, data_only=False, keep_links=True, rich_text=True)`. Inspect sheet names, affected values and types, formulas, styles, merged ranges, named ranges, and any tables or drawings needed by the request. Change only intended cells or formatting and retain the rest. Use pandas only for data transformations, then write results to the intended cells with openpyxl; do not overwrite an existing workbook with a DataFrame export. XlsxWriter is for new workbooks only.

Write values according to their meaning, not their appearance:

- Text identifiers, leading zeros and integers beyond Excel's 15-digit numeric precision remain strings. Set `cell.value = text` and `cell.data_type = "s"` for user-provided text, including strings starting with `=` or resembling error codes. A text number format alone does not prevent formula inference. With XlsxWriter use `write_string`, and disable `strings_to_formulas` and `strings_to_urls` for generic user data.
- Write quantities as numbers, booleans as `True`/`False`, and dates as Python `date`/`datetime` with an appropriate number format. Preserve source date meaning; resolve timezone semantics before writing timezone-free Excel dates. Formatting a numeric cell as `00000` does not turn it into an identifier.
- Only write a formula when the task intentionally calls for one: `cell.value = "=SUM(B2:B3)"` or XlsxWriter `write_formula`. Use formulas for requested derived totals; never infer a formula from arbitrary input text. Python libraries do not calculate formulas, and XlsxWriter's default cache is not a calculated result.

Do not rename `.xls`, `.xlsb`, `.xlsm`, or encrypted inputs to `.xlsx`. They require a supported conversion or separate workflow. openpyxl does not guarantee fidelity for every drawing, extension, external connection, or macro feature. If requested preservation exceeds its support, explain the concrete limitation before a lossy operation and use an explicit new output path; do not silently strip features or claim an unchanged workbook. This skill does not provide a macro-editing workflow.

## Verify and deliver

Reopen the saved file with `data_only=False`. Check the requested sheets, real cell values and types, formulas and formats, plus required unchanged sheets, named ranges, merged cells and other structures. Compare style properties rather than internal style IDs. Check the source hash when preserving an existing input. A successful save alone is insufficient.

When the user requests calculated values, or delivery depends on updated formula results, load `read_skill({"name":"office-xlsx","file":"references/recalculate.md"})` and follow its CLI and cache checks. Otherwise structural checks suffice; do not claim new calculations from absent or stale caches.

Load `read_skill({"name":"office-xlsx","file":"references/render.md"})` for image exports, requested visual inspection, or tasks whose primary goal is appearance (fill colors, alignment, spacing, sizing or layout), unless the user explicitly skips inspection. New files, data edits and formula edits with incidental bold headers or number formats do not require rendering. Recalculation and visual inspection are separate operations.

Register the actual final workbook with `present({"files":[{"path":"result.xlsx"}]})`, using its real workspace path. The existing file card is sufficient for delivery; preview support is optional, and the basic text preview may reject XLSX binary content. No external skill or advanced preview is required. `present` registers the source path without copying it: keep the file in place and omit scripts and inspection images unless requested. If calculation or visual verification is incomplete, retain and deliver the usable workbook with an accurate status; never describe an unverified result as passed.

Adapted to B07/B10/B12/B15 from DSH 0.2.2-alpha.2, commit `f3803c96974ad4a94195fb97e5c637e9c2a3afe3`, `packages/skill/skill-office/assets/office-xlsx/SKILL.md`. The pinned upstream assets and license remain in the primary runtime.
