# Recalculate and verify formula caches

Use only when requested results or the deliverable depend on fresh calculated values. Resolve the bundled `node`, `python` and `cli` paths as described in this skill. Through the authorized Shell, run the B10 LibreOffice Kit CLI; quote every path. PowerShell requires `&` before the executable.

```sh
"<node>" "<cli>" recalculate --input "edited.xlsx" --output "result.xlsx"
```

Use a new output path and retain the input. Check command status and diagnostics before examining the output. A failed command, missing engine or missing output does not establish successful recalculation. Do not invoke system soffice, npx, a replacement engine, or manually inject formula caches to hide a failure. Report the runtime diagnostic and preserve the usable workbook.

Reopen the output twice with the bundled openpyxl: `load_workbook(path, data_only=False)` for formulas and `load_workbook(path, data_only=True)` for cached values. Verify the requested formula expressions still exist, dependent cells have the expected values and types, and required unchanged sheets, data, styles and named ranges survive. For example, after changing B2 to 20 while B3 stays 18, B4 must still contain `=SUM(B2:B3)` and its numeric cached value must be 38. Check requested cross-sheet dependencies too.

Check non-formula cell types in both views as well. The pinned LOKit can serialize boolean constants as `=TRUE()` / `=FALSE()` formulas with boolean caches. That preserves the logical value but changes the editable cell type; do not call it lossless preservation. Report any observed normalization or structural change with the separate recalculated file. If the request requires exact original cell types or structures, keep and present the pre-recalculation workbook and state that the combined preservation/calculation requirement was not met. Do not silently select the changed output or rewrite it with openpyxl to hide the difference.

Inspect relevant cached cells for Excel errors (`data_type == "e"`, such as `#REF!`, `#DIV/0!`, `#VALUE!`, or `#NAME?`), missing required results, and values inconsistent with the inputs. An engine can exit successfully while a formula evaluates to an error. Distinguish a deliberately empty formula result from a missing required numeric result. Do not substitute zero or a static value, erase the formula, or claim correctness from exit status alone. Fix a formula only within the user's request, then recalculate and recheck the changed workbook.

Reading with `data_only=True` never computes values. Neither openpyxl nor XlsxWriter evaluates formulas. Do not save the verified output again with openpyxl: saving can clear formula caches. If a later edit is needed, recalculate that new version and verify it again before presenting it.

Rendering images is a separate operation and cannot prove that the source workbook's caches were refreshed. Recalculation also does not prove appearance or complete Excel feature compatibility. Present the verified workbook, or retain the usable pre-recalculation workbook and clearly report the failed calculation check; never replace formulas with constants to fabricate success.

Reference: DSH `f3803c96974ad4a94195fb97e5c637e9c2a3afe3`, `packages/skill/skill-office/assets/office-recalculate/SKILL.md`.
