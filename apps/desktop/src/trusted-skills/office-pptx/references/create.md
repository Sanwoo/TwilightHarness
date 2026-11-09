# Editable slide construction

Use python-pptx's object model. Select a suitable layout, set slide width/height explicitly, and use `Inches`/`Cm` for geometry and `Pt` for font sizes. Align both the shape box and its paragraphs: centered text inside an off-center box is not a centered title. Set table column widths, row heights, margins, and text sizes so the intended content fits. Choose a locally available font with the requested language's glyphs; do not assume an installed Latin font covers Chinese.

This small 16:9 example demonstrates editable objects. Adapt content, layout, font, and local image path to the task; it is not a required deck design. Run a workspace script with the absolute bundled Python:

```python
from pathlib import Path
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE, XL_LEGEND_POSITION
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
from pptx.util import Inches, Pt

p = Presentation()
p.slide_width, p.slide_height = Inches(13.333), Inches(7.5)
font_name = "Noto Sans CJK SC"  # Select a font actually available on this host.
s = p.slides.add_slide(p.slide_layouts[5])
title = s.shapes.title
title.left, title.top = Inches(0.6), Inches(0.3)
title.width, title.height = p.slide_width - Inches(1.2), Inches(0.8)
para = title.text_frame.paragraphs[0]
para.alignment = PP_ALIGN.CENTER
run = para.add_run()
run.text = "季度业务回顾"
run.font.name, run.font.size = font_name, Pt(30)

body = s.shapes.add_textbox(Inches(0.7), Inches(1.25), Inches(7), Inches(0.7))
body.text_frame.word_wrap = True
run = body.text_frame.paragraphs[0].add_run()
run.text = "营收由 12 增至 18；图表可直接编辑。"
run.font.name, run.font.size = font_name, Pt(20)

table = s.shapes.add_table(3, 2, Inches(0.7), Inches(2.2), Inches(4.2), Inches(1.8)).table
table.columns[0].width, table.columns[1].width = Inches(2.4), Inches(1.8)
for row, values in zip(table.rows, [("季度", "营收"), ("第一季", "12"), ("第二季", "18")]):
    row.height = Inches(0.6)
    for cell, value in zip(row.cells, values):
        cell.text = value
        cell.vertical_anchor = MSO_ANCHOR.MIDDLE
        for para in cell.text_frame.paragraphs:
            for run in para.runs:
                run.font.name, run.font.size = font_name, Pt(18)

data = CategoryChartData()
data.categories = ["第一季", "第二季"]
data.add_series("营收", [12, 18])
chart = s.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED,
    Inches(5.5), Inches(2.2), Inches(7.1), Inches(4.4), data).chart
chart.has_legend = True
chart.legend.position = XL_LEGEND_POSITION.BOTTOM
chart.font.name, chart.font.size = font_name, Pt(16)

# Use an authorized local asset; width alone preserves its aspect ratio.
image_path = Path("local-image.png")
if image_path.exists():
    s.shapes.add_picture(str(image_path), Inches(0.7), Inches(4.5), width=Inches(3.8))
s.notes_slide.notes_text_frame.text = "讲者备注：营收单位为万元。"
p.save("report.pptx")
```

If an image is required and no authorized asset is available, report the missing input instead of silently omitting it. Check the scaled image height against the remaining area. Keep charts native; `CategoryChartData` creates an embedded workbook, whereas a chart screenshot does not. For an existing chart, inspect the current series/categories before `replace_data` and preserve its other properties. Avoid guessing a text box's overflow from character counts: reopen for geometry/content and render when visual verification is required.
