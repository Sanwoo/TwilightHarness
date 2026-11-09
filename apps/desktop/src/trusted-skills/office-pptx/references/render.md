# PowerPoint visual inspection and requested exports

Use the B10 Node and LOKit CLI paths obtained in this skill's entrypoint. All commands run through the existing authorized Shell/process host. Do not invoke a system renderer, install tools, or build an alternate pipeline after failure.

## Gate and render

Before generating inspection-only images, check the current model input modalities supplied by the host. They must include `image`; availability of `read_image` alone is not evidence. If image support is absent or unknown, finish structure/data checks, report visual inspection incomplete, and do not generate QA previews or switch models. User-requested image exports may still be produced without claiming they were visually checked.

Render the final saved PPTX. Use only the requested/affected slides, batched in one `--pages` argument; render every page only for a whole-deck review. Reuse previews of an unchanged source. For QA create a unique private parent inside the authorized workspace and give the CLI an uncreated child directory:

```sh
preview_root=$(mktemp -d "./.pptx-qa.XXXXXXXX")
"<node>" "<cli>" render --input "report-edited.pptx" --output-dir "$preview_root/render" --pages "1,3"
```

In PowerShell create a workspace parent `.pptx-qa-` plus `[guid]::NewGuid().ToString('N')`, and invoke `& "<node>" "<cli>" ... --pages "1,3"`. Keep its uncreated `render` child and quote every path. Do not use a fixed preview directory. Keep the exact parent path until inspection ends; clean only that parent, even on failure. Never clean the workspace, source deck, requested outputs, or another run's previews. Explicit image exports use the requested destination and are retained.

Read the JSON manifest (image paths, page count, fragment rectangles and missing-font diagnostics). Verify it covers the selected slides. Missing/substituted fonts must be reported; they are not proof of unreadable text, but exact typography cannot be accepted as verified. If appearance changes are authorized, use an available language-capable font and rerender affected slides. Otherwise retain the source formatting and state the fidelity limitation. Do not download fonts on your own.

Before reading images, check once for blank output if needed using bundled Pillow. Composite RGBA onto white so transparent RGB noise cannot conceal a blank result:

```python
from PIL import Image
with Image.open(image_path) as image:
    rgba = image.convert("RGBA")
    visible = Image.alpha_composite(Image.new("RGBA", rgba.size, "white"), rgba).convert("RGB")
    blank = all(low == high for low, high in visible.getextrema())
```

Nonuniform pixels can be only a page border. If the one image inspection shows no visible slide content, apply the same blank-result stop; do not treat the pixel check as approval to retry.

A blank image for populated content is a failed preview. Stop visual checks immediately for this task; do not render or read again, including after edits/copies or changes to pages, DPI, formats or print settings. Preserve the source and requested outputs and finish applicable structure checks. If those pass, use exactly one visual-status sentence: “内容与结构检查通过；视觉检查未完成。” or “Content and structure checks passed; visual inspection was not completed.” Do not claim all checks passed or add a preview explanation in that blank-result reply.

For nonblank output use `read_image` on **every** selected slide, checking text overflow, clipping, unintended overlap, title/shape alignment, table widths/heights, contrast, missing glyphs and chart labels. A pixel check, image read or exit code zero is not visual acceptance. If an image exceeds the file tool's size limit, use Pillow to create a readable QA-sized copy of the existing nonblank image; do not rerender merely to fit the reader. Correct layout in the source, reopen it and rerender changed pages, unless a blank result has stopped the task's visual checks. State any unresolved defect. Remove only the private QA parent after inspection; final replies must not link removed previews. LOKit rendering does not certify native PowerPoint fidelity or media playback.

## PDF only when requested

Run `"<node>" "<cli>" convert --input "report-edited.pptx" --output "report-edited.pdf"` (PowerShell: prefix `&`). Check the command result, nonempty PDF and `%PDF-` signature. Preserve the PPTX on conversion failure. Do not use PDF conversion as a workaround or diagnostic for a blank preview, or claim PDF visual verification from its signature. Register the requested PDF with `present` alongside the PPTX; leave QA images out of delivery.
