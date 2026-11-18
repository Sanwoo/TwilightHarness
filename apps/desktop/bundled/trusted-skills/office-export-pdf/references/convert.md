# Convert and verify a requested PDF

All commands run through the existing authorized Shell/process host. B10 prepares and verifies its locked runtime before B12 starts the Shell and places its Node and Python first on PATH. This carrier has no `load_workspace_dependencies` tool. Resolve the absolute paths from that bundled Node, using B10's `runtimePaths` layout:

```sh
node -e 'const p = require("node:path"); const fs = require("node:fs"); const root = p.resolve(p.dirname(process.execPath), "../.."); const paths = { node: process.execPath, python: p.join(root, "python", ...(process.platform === "win32" ? ["python.exe"] : ["bin", "python3.12"])), cli: p.join(root, "office/node_modules/@deepseek-ai/libreoffice-kit/lib/cli.js") }; for (const path of Object.values(paths)) fs.accessSync(path); console.log(JSON.stringify(paths));'
```

Use those absolute paths for subsequent commands. Do not fall back to a system Node/Python/soffice, invoke npx, download another engine, or write into the shared runtime. An absent command on the user's PATH does not establish that B10 is missing. If B10 preparation or the CLI fails, report its diagnostic and retain the source. The existing runtime settings own repair; this skill does not install a sidecar.

## Existing Office source

Choose an accessible regular DOC/DOCX, XLS/XLSX or PPT/PPTX source and a fresh `.pdf` destination in the Session workspace. Do not open and resave a workbook just for export: that can change formulas, features or print settings. The CLI preserves the input and refuses an existing output. Quote every path. In Bash:

```sh
"<node>" "<cli>" convert --input "input.docx" --output "result.pdf" --timeout-ms 120000
```

In PowerShell use `& "<node>" "<cli>" convert --input "input.docx" --output "result.pdf" --timeout-ms 120000`. Set the Shell tool's `timeout_ms` to 150000 so its process host also bounds execution and can terminate descendants. Do not use background execution for this export.

Capture the source SHA-256 before conversion and compare it afterward. Check the Shell status and exit code, then inspect the new file, not an old PDF from a previous attempt. A task-local Python script can perform these checks and the exact same CLI call together; invoke it with the returned absolute Python, `-I -B`, and the four path arguments:

```python
import hashlib
import json
from pathlib import Path
import subprocess
import sys

node, cli, source_arg, output_arg = sys.argv[1:]
source = Path(source_arg).resolve(strict=True)
output = Path(output_arg).absolute()
if source.suffix.lower() not in {".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx"}:
    raise ValueError("Unsupported Office source format")
if not source.is_file() or source.stat().st_size == 0:
    raise ValueError("Office source must be a nonempty regular file")
if output.suffix.lower() != ".pdf" or output.exists() or output.is_symlink():
    raise ValueError("Choose a new .pdf output path")
before = hashlib.sha256(source.read_bytes()).hexdigest()
subprocess.run(
    [node, cli, "convert", "--input", str(source), "--output", str(output), "--timeout-ms", "120000"],
    check=True,
)
if not output.is_file() or output.stat().st_size == 0:
    raise ValueError("Conversion produced no nonempty PDF file")
with output.open("rb") as stream:
    if stream.read(5) != b"%PDF-":
        raise ValueError("Conversion output has no PDF signature")
if hashlib.sha256(source.read_bytes()).hexdigest() != before:
    raise ValueError("Source changed during conversion; preservation was not verified")
print(json.dumps({"pdf": str(output), "bytes": output.stat().st_size, "source_sha256": before,
                  "checks": ["exit-success", "nonempty-file", "pdf-signature", "source-unchanged"]}))
```

Read the CLI JSON result and stderr as well as the validation result. Report missing/substituted fonts and failures at the export step. Preserve the source on every failure. Do not present the output after a nonzero/cancelled/timed-out command or failed check, even if a partial file remains. Do not silently repeat the same failed conversion. A PDF header confirms the file type, not page content, visual layout or native Office fidelity. Do not install or import PDF reading libraries for these checks.

## PDF from requested content

When no Office source exists and the user asks for a content-based PDF, author a minimal task-specific DOCX with the locked Python and python-docx. Use a fresh workspace filename, not `docx.py`, and do not overwrite existing files. For example:

```python
from pathlib import Path
from docx import Document

source = Path("report-source.docx")
if source.exists():
    raise FileExistsError(source)
document = Document()
document.add_heading("Report", level=0)
document.add_paragraph("Replace this with the user's requested content.")
document.save(source)
saved = Document(source)
assert saved.paragraphs[0].text == "Report"
assert saved.paragraphs[1].text == "Replace this with the user's requested content."
```

Adapt and verify the actual requested text, then convert that saved DOCX with the same checks above. Retain the usable DOCX even if export fails. Creating this minimal source does not require `office-docx`, `office-xlsx` or `office-pptx`. Deliver the PDF, and deliver the source only when requested.
