---
name: office-export-pdf
description: Export DOC/DOCX, XLS/XLSX, or PPT/PPTX to a verified PDF, with visual inspection only when requested or appearance is the task's focus.
metadata:
  version: "1.0.0"
---

# Office to PDF

Use this independent skill for a requested PDF export. It needs only the existing workspace, Shell, runtime and `present` tools; no other Office or PDF skill is required. Skill text never grants file access or bypasses Shell approval. Keep source files and requested outputs in the authorized Session workspace.

Load `read_skill({"name":"office-export-pdf","file":"references/convert.md"})` before conversion. That reference resolves B10's absolute Node, Python and LOKit CLI paths and describes the bounded `convert --input ... --output ...` operation through B12. Supported source extensions are DOC, DOCX, XLS, XLSX, PPT and PPTX. Reject other formats; do not rename them to pretend they are supported. For a request to create a PDF from content, the reference includes a minimal python-docx source workflow that does not need another authoring skill.

Use a new `.pdf` destination, preserve the source, and keep workbook print areas, page setup and scaling unchanged unless the user explicitly requests print-layout changes. Check the actual command result, regular nonempty output, `%PDF-` signature and unchanged source hash before delivery. A successful command alone is insufficient. On format, engine, timeout or output-validation failure, report the failed operation and available source; never register a missing, empty or invalid PDF, repeatedly convert an unchanged source, or install an alternative engine or reader. Report missing-font diagnostics and the resulting fidelity limitation without claiming exact native Office typography or pagination.

Ordinary export ends after conversion and file checks. Do not load rendering instructions, generate QA images, search for a PDF reader or install tools merely to prove conversion succeeded. When the user explicitly requests images, visual inspection, or appearance is the primary goal, separately load `read_skill({"name":"office-export-pdf","file":"references/render.md"})`. Check current model image capability before inspection-only rendering, and render the final PDF directly. A failed or blank preview never calls for another conversion.

Register only the verified, requested PDF with `present({"files":[{"path":"result.pdf","description":"PDF exported; file signature and source preservation verified."}]})`, adapting the description to the user's language and actual checks. Include the source Office file only if requested. Keep registered files in place: B15 records their paths without copying them. Existing file cards provide a system-open action for PDF viewing; the basic text preview is not a PDF reader. QA images, scripts and caches are not deliverables unless requested. If visual inspection is unavailable or incomplete, the verified PDF may still be delivered with that limitation; never imply visual acceptance from conversion checks.

Adapted to B07/B10/B12/B15 from DSH 0.2.2-alpha.2, commit `f3803c96974ad4a94195fb97e5c637e9c2a3afe3`, `packages/skill/skill-office/assets/office-export-pdf/SKILL.md` and `office-render/SKILL.md`. The pinned upstream assets and license remain in the primary runtime.
