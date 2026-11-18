# Worksheet images and visual inspection

Use for requested image exports, visual inspection, and tasks primarily changing appearance. For data/formula work with incidental basic formatting, complete the data checks without rendering.

Before generating inspection-only images, establish that the current model accepts image input from a known session/model capability declaration or already accepted image input. The presence of `read_image` alone is not proof. If support is absent or unknown, finish content and structure checks and report the requested visual check as unavailable; do not generate unreadable inspection images, try image reads, or select a second model. Explicitly requested image exports may still be generated and delivered.

## Render the final saved workbook

Resolve the absolute bundled `node` and `cli` paths from this skill's runtime instructions. Use the authorized Shell and the CLI `render` operation. Do not use conversion to PDF, system soffice, npx or another rendering pipeline to work around a failed render.

For inspection, create a unique private parent inside the workspace and pass a nonexistent child directory as `--output-dir`. In Bash:

```sh
preview_root=$(mktemp -d "./.xlsx-preview.XXXXXXXX")
"<node>" "<cli>" render --input "result.xlsx" --output-dir "$preview_root/render" --sheet "Revenue" --range "A1:B4"
```

In PowerShell, create a workspace parent named `.xlsx-preview-` plus `[guid]::NewGuid().ToString('N')`, then use `& "<node>" "<cli>" render` with an uncreated `render` child. Quote paths and sheet names. The parent inherits workspace ACLs. For requested image exports, use and retain the requested output location instead.

Select only the exact requested sheet and affected A1 range, including relevant charts or drawings. Worksheet indexes are not PDF page numbers. Do not change print areas, page setup or scaling unless the user requested print layout. Read the returned JSON manifest for actual image paths, page/fragment counts and rectangles, and missing-font diagnostics. Inspect all fragments of the requested region for pagination, clipping, column widths, alignment, headings, contrast and number formats as applicable. Successful command execution is not visual verification.

Use `read_image` once per needed image and inspect the actual content. Reuse existing images for an unchanged source. Rerender only following requested source changes or for previously unrendered requested regions, subject to the stop rule below. Keep the private parent until inspection finishes, then remove only that parent, even after a failed render. Never remove the workspace or link deleted previews in the reply.

## Stop on unreadable or blank output

An unsupported-image or unreadable-image result ends image-reading attempts for this task. Retain the workbook and finish data checks; do not repeat reads, switch models, or replace the renderer.

For populated content, a fully transparent or uniformly blank image means visual inspection failed. If a pixel check is needed, composite RGBA onto white first and check once; invisible RGB values do not establish visible content. After a blank result, stop all visual retries for this task immediately, including after editing or copying the source. Do not try another range, sheet, page, DPI, format, diagnostic export, or print setting. This stop rule overrides rerender-after-edit guidance.

If content and structure checks passed but visual inspection could not finish, name the workbook and verified edits, then include exactly one visual-status sentence: “内容与结构检查通过；视觉检查未完成。” (English: “Content and structure checks passed; visual inspection was not completed.”). Do not add a preview bullet or describe blank pixels. Report any data-check failures separately and never claim all checks passed.

Rendered images do not refresh formula caches in the saved workbook and do not guarantee native Excel fidelity. Keep and present the usable workbook even when inspection is incomplete; register requested image exports separately, and omit temporary inspection images.

Reference: DSH `f3803c96974ad4a94195fb97e5c637e9c2a3afe3`, `packages/skill/skill-office/assets/office-render/SKILL.md`.
