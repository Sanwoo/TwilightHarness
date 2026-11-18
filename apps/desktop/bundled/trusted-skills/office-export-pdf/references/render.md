# Requested PDF images and visual inspection

This is separate from ordinary export validation. Use the B10 absolute Node, Python and LOKit CLI paths from `references/convert.md`, through the authorized B12 Shell. Render the final saved PDF directly, without another conversion or a PDF reading library. Preserve its Office source and print settings.

Before generating inspection-only images, check the current model input modalities supplied by the host. They must include `image`; the existence of `read_image` alone is insufficient. If support is absent or unknown, retain the verified PDF, report only the conversion/content checks actually completed and mark visual inspection incomplete. Do not generate unreadable previews, retry image reads, switch models or install a reader. Explicitly requested image exports can still be produced without claiming visual inspection.

## Render the selected pages

For QA create a unique private parent in the authorized Session workspace and pass an uncreated child directory to the CLI. In Bash:

```sh
preview_root=$(mktemp -d "./.pdf-qa.XXXXXXXX")
"<node>" "<cli>" render --input "result.pdf" --output-dir "$preview_root/render" --pages "1,3" --timeout-ms 120000
```

Use `--pages "all"` only for a requested whole-document review; otherwise batch the requested pages in one call. In PowerShell create a workspace parent `.pdf-qa-` plus `[guid]::NewGuid().ToString('N')`, then use `& "<node>" "<cli>" render` with its uncreated `render` child. Quote every path and the comma-separated page list. Set the Shell `timeout_ms` to 150000. Requested image exports use the user's output location and are retained.

Read the command result and returned JSON manifest for page count, selected image paths, fragment rectangles and missing-font diagnostics. Verify the manifest covers the requested pages; worksheet numbers are not PDF page numbers. Reuse images of an unchanged PDF. Rerender only after requested changes or for previously unrendered requested pages, subject to the blank-result stop below. Do not adjust print areas, scaling or page setup to make a preview pass unless requested.

If needed, check for blank pixels once with bundled Pillow, compositing onto white first:

```python
from PIL import Image
with Image.open(image_path) as image:
    rgba = image.convert("RGBA")
    visible = Image.alpha_composite(Image.new("RGBA", rgba.size, "white"), rgba).convert("RGB")
    blank = all(low == high for low, high in visible.getextrema())
```

For nonblank output, inspect every requested page with `read_image`. Verify expected text, headings, tables, chart labels, clipping, overlap, spacing, alignment, contrast and missing glyphs as applicable. Nonuniform pixels can be only a page border; they do not establish useful content. If needed, use Pillow to resize an existing nonblank image for the image tool's limits instead of rendering again. CLI success, a page count and image loading alone do not prove visual correctness. Report unresolved defects and font substitutions; LOKit rendering does not guarantee native Office pagination or typography.

## Stop and deliver accurately

A fully transparent or uniformly blank preview for populated content ends visual checks for this task immediately. The same applies when inspection shows only an empty page or border. Do not render or read again, including after source edits/copies or changes to pages, DPI, format, print settings, or diagnostic exports. Never repeat PDF conversion to investigate a failed preview. An unsupported or unreadable image result also ends image-reading attempts. Do not substitute an engine or install tools.

Retain the usable source and verified PDF, and finish applicable content checks. If content and structure checks passed, include exactly one visual-status sentence: “内容与结构检查通过；视觉检查未完成。” or “Content and structure checks passed; visual inspection was not completed.” Do not claim checks that were not performed, add a preview bullet or explain blank pixels in that reply. If only conversion/file checks passed, state exactly those checks and that visual inspection was not completed.

Keep the exact private QA parent until inspection finishes, then remove only that parent, including after failure. Never remove the workspace or registered outputs, and never link removed previews. Use `present` for the verified PDF and any explicitly requested source/images only; QA images and caches are not automatically delivered.
