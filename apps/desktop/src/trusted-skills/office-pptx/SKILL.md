---
name: office-pptx
description: Create, edit, and verify editable PowerPoint (.pptx) slides, including requested layout and visual checks.
metadata:
  version: "1.0.0"
---

# PowerPoint presentations

Use this skill for PowerPoint creation or edits. Keep the user's language, requested slide range, and existing design. Write task-specific Python scripts and new outputs in the authorized Session workspace using the existing file and Shell tools. Skill guidance does not grant access or bypass Shell approval. Never write into the shared runtime or skill directory. Avoid script names such as `pptx.py`, `inspect.py`, or `zipfile.py` that shadow libraries.

## Bundled execution

B10's process host prepares and verifies the fixed runtime before Shell execution and puts its Node and Python first on PATH. This carrier has no `load_workspace_dependencies` tool. Obtain the absolute paths from that bundled Node in the authorized Shell; these paths follow B10's `runtimePaths` layout:

```sh
node -e 'const p = require("node:path"); const fs = require("node:fs"); const root = p.resolve(p.dirname(process.execPath), "../.."); const paths = { node: process.execPath, python: p.join(root, "python", ...(process.platform === "win32" ? ["python.exe"] : ["bin", "python3.12"])), cli: p.join(root, "office/node_modules/@deepseek-ai/libreoffice-kit/lib/cli.js") }; for (const path of Object.values(paths)) fs.accessSync(path); console.log(JSON.stringify(paths));'
```

Use the returned Python with `-I -B` and `python-pptx`; Pillow may handle local images. Use the returned Node and LOKit CLI for rendering. Do not install dependencies, search for a system interpreter/soffice, invoke npx, or substitute a renderer. If preparation or execution fails, preserve any generated source, report the failed operation, and use the existing runtime settings for recovery.

## Choose the work

- **Create:** read `references/create.md` through `read_skill` before authoring. Produce editable text, tables, and native charts with embedded data; local images remain image objects. An entire slide rendered as an image is not an editable presentation. Do not fetch or generate remote assets without authorization.
- **Edit:** inspect the existing layouts, object identities, runs, tables, charts, notes, and package parts first. Modify only the requested objects and save a new `.pptx` unless the user explicitly requests overwriting. Prefer `run.text` changes; assigning `shape.text`, `paragraph.text`, or clearing a text frame destroys mixed run formatting. Preserve slide order/count, untouched slides, notes, and existing relationships.
- **Unsupported content:** animation, SmartArt, embedded objects, special media, and extensions are not safely editable merely because python-pptx can open the file. Do not rebuild those slides. Identify the affected features and explain the supported edit scope. For a simple text edit, retain their XML/parts and verify preservation; if that cannot be established, stop the unsafe edit and report the limitation. Rendering does not verify animation or playback.

After any save, read `references/verify.md` and reopen the actual output with python-pptx. Check requested slide count, titles/body, run formatting, notes, table cells, and native chart series **and embedded workbook data**, including required unchanged content. Structure checks do not prove text fit or rendering fidelity.

For requested images, visual acceptance, or work focused on layout, spacing, sizing, or alignment, read `references/render.md` and follow its image-capability gate and CLI workflow. Honor an explicit request to skip rendering. Incidental basic formatting in a content edit does not itself require rendering. Only a whole-deck review requires every slide; otherwise inspect all requested/affected slides.

## Deliver

Register the verified final source with `present({"files":[{"path":"report-edited.pptx"}]})`. Paths resolve against the Session cwd; keep the actual file in place because present registers paths, not copies. QA images are temporary and are not deliverables unless requested. Provide a PDF only on request, following the conversion instructions in `references/render.md`; keep the PPTX. State content/structure results separately from unfinished visual checks and unsupported features. Never claim complete visual acceptance from file creation, successful rendering, or image loading alone.
