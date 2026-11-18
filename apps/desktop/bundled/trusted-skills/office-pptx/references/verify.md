# Reopen and preserve

Reopen the saved file using the bundled `Presentation(path)`. Check the requested expectations, not just that parsing succeeds:

- Slide count/order and dimensions; title and body text, including text inside groups.
- Requested run fonts, sizes, colors, and paragraph/shape alignment. For centered shapes verify `abs(2 * shape.left + shape.width - presentation.slide_width) <= 1` in EMU as well as paragraph alignment.
- Table row/column counts, cells, sizing and merges; pictures remain image objects with the expected local image bytes.
- Notes on every affected and required unchanged slide. Use `slide.has_notes_slide` before accessing notes so inspection does not create missing notes.
- Chart type, categories, series values and the embedded workbook, not just cached chart XML.

For a small generated category chart, the following checks its workbook without another library. Adjust the expected cells to the actual chart data (multi-series and multi-level categories use different layouts):

```python
from io import BytesIO
from zipfile import ZipFile
from xml.etree import ElementTree as ET
from pptx import Presentation

p = Presentation("report.pptx")
assert len(p.slides) == 1
assert p.slides[0].shapes.title.text == "季度业务回顾"
assert p.slides[0].notes_slide.notes_text_frame.text == "讲者备注：营收单位为万元。"
chart = next(shape.chart for shape in p.slides[0].shapes if shape.has_chart)
assert [category.label for category in chart.plots[0].categories] == ["第一季", "第二季"]
assert list(chart.series[0].values) == [12, 18]
ns = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
with ZipFile(BytesIO(chart.part.chart_workbook.xlsx_part.blob)) as workbook:
    strings = ET.fromstring(workbook.read("xl/sharedStrings.xml"))
    shared = ["".join(item.itertext()) for item in strings]
    sheet = ET.fromstring(workbook.read("xl/worksheets/sheet1.xml"))
    cells = {}
    for cell in sheet.findall(".//s:c", ns):
        value = cell.findtext("s:v", default="", namespaces=ns)
        cells[cell.attrib["r"]] = shared[int(value)] if cell.get("t") == "s" else value
    assert {key: cells[key] for key in ("B1", "A2", "B2", "A3", "B3")} == {
        "B1": "营收", "A2": "第一季", "B2": "12", "A3": "第二季", "B3": "18"
    }
```

For existing decks, workbook strings can be inline, rich text, or shared; inspect the embedded workbook's relationships and actual sheet XML rather than assuming `sheet1.xml`. Check all relevant series and data cells. Do not rewrite the embedded workbook just to validate it.

## Editing a supplied file

Capture source bytes or SHA-256 before editing and confirm they are unchanged afterwards. Inspect the target runs first. For a replacement within one run, assign only that run's text. For replacements spanning mixed runs, deliberately map the replacement onto the affected runs; never flatten the entire text frame. Preserve paragraphs, hyperlinks and notes outside the requested change.

Compare pre/post content and formatting of untouched slides and all notes. Also inspect the `.pptx` ZIP entries and relationships: a simple text-only edit should preserve untouched slide XML, notes, media, charts, embedded workbooks, and extension parts. Compare relevant bytes (or canonical XML when serialization alone differs); inspect any difference instead of treating a successful save as preservation. For animation/SmartArt/media, also compare their referenced parts and XML on the changed slide. Do not drop or rebuild unsupported objects to make the comparison pass. If preservation cannot be verified, retain the original and describe the limitation; do not deliver a lossy replacement as a successful edit.

These checks establish content, data and package preservation, not PowerPoint animation/media playback or visual fidelity. For visual requirements continue with `references/render.md`.
