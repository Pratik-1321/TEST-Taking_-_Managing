import html
import json
import sys
import pymupdf


def esc(v):
    return html.escape(str(v or ''))


def build_html(data: dict) -> str:
    test = data['test']
    rep = data['report']
    rows_html = []
    for item in rep['breakdown']:
        num = item['number']
        word = item.get('word') or ''
        prompt = item.get('prompt') or ''
        q_label = f"<b>{esc(word)}</b><br/><span style='color:#555;font-size:8.5pt;'>{esc(prompt)}</span>" if word else esc(prompt)
        opts = item.get('options') or {}
        sel = item.get('selected')
        corr = item.get('correct')
        sel_text = f"<b>{esc(sel)}.</b> {esc(opts.get(sel, ''))}" if sel else "<span style='color:#888;'>Skipped</span>"
        corr_text = f"<span style='color:#16794c;'><b>{esc(corr)}.</b> {esc(opts.get(corr, ''))}</span>"
        status = item.get('status')
        marks = item.get('marks', 0)
        if status == 'correct':
            m_html = f"<span style='color:#16794c;font-weight:bold;'>+{marks}</span>"
        elif status == 'wrong':
            m_html = f"<span style='color:#c6362c;font-weight:bold;'>{marks}</span>"
        else:
            m_html = "<span style='color:#666;'>0</span>"

        bg = '#ffffff' if num % 2 == 1 else '#faf8f3'
        rows_html.append(
            f"<tr style='background:{bg};'>"
            f"<td style='text-align:center;font-weight:bold;'>{num}</td>"
            f"<td>{q_label}</td>"
            f"<td>{sel_text}</td>"
            f"<td>{corr_text}</td>"
            f"<td style='text-align:center;'>{m_html}</td>"
            f"</tr>"
        )

    return f"""
<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  body {{ font-family: sans-serif; color: #161c26; font-size: 9.5pt; margin: 0; }}
  .banner {{ background-color: #0b1733; color: #ffffff; padding: 14px 18px; border-bottom: 3px solid #c5922e; margin-bottom: 12px; }}
  .eyebrow {{ color: #d4a138; font-size: 8pt; font-weight: bold; letter-spacing: 1.5px; text-transform: uppercase; }}
  .title {{ font-size: 18pt; font-weight: bold; margin: 4px 0 2px; color: #ffffff; }}
  .sub {{ font-size: 9.5pt; color: #d6def0; }}
  .meta-box {{ background-color: #fbf8f1; border: 1px solid #e4ded0; padding: 9px 12px; margin-bottom: 12px; font-size: 9pt; }}
  .kpi-table {{ width: 100%; border-collapse: collapse; margin-bottom: 14px; }}
  .kpi-table td {{ border: 1px solid #e4ded0; background: #fbf8f1; text-align: center; padding: 8px 6px; width: 20%; }}
  .kpi-val {{ font-size: 14pt; font-weight: bold; color: #102147; }}
  .kpi-lbl {{ font-size: 7.5pt; color: #5d6778; text-transform: uppercase; letter-spacing: 0.8px; }}
  .q-table {{ width: 100%; border-collapse: collapse; font-size: 8.8pt; }}
  .q-table th {{ background-color: #0b1733; color: #ffffff; text-align: left; padding: 7px 6px; font-weight: bold; }}
  .q-table td {{ border-bottom: 1px solid #e8e2d5; padding: 6px 6px; vertical-align: top; }}
</style>
</head>
<body>
  <div class="banner">
    <div class="eyebrow">{esc(test.get('instituteHeader') or 'IMS AHMEDABAD · STUDENT RESULT')}</div>
    <div class="title">{esc(rep['studentName'])} — Result Card</div>
    <div class="sub">{esc(test['title'])} · {esc(test.get('subtitle') or '')} · +{test['positiveMarks']} / -{test['negativeMarks']}</div>
  </div>

  <div class="meta-box">
    <b>Registered Mobile:</b> {esc(rep.get('whatsapp') or '—')} &nbsp;&nbsp;|&nbsp;&nbsp;
    <b>Batch:</b> {esc(rep.get('batch') or '—')} &nbsp;&nbsp;|&nbsp;&nbsp;
    <b>Email:</b> {esc(rep.get('email') or '—')} &nbsp;&nbsp;|&nbsp;&nbsp;
    <b>Submitted:</b> {esc(str(rep.get('submittedAt') or '')[:19].replace('T', ' '))}
  </div>

  <table class="kpi-table">
    <tr>
      <td><div class="kpi-val">{rep['score']} / {rep['maxScore']}</div><div class="kpi-lbl">Score</div></td>
      <td><div class="kpi-val">#{rep.get('rank') or '-'} / {rep.get('totalAppeared') or 1}</div><div class="kpi-lbl">Rank</div></td>
      <td><div class="kpi-val">{rep['accuracy']}%</div><div class="kpi-lbl">Accuracy</div></td>
      <td><div class="kpi-val">{rep['correct']} / {rep['wrong']}</div><div class="kpi-lbl">Correct / Wrong</div></td>
      <td><div class="kpi-val">{rep['skipped']}</div><div class="kpi-lbl">Skipped</div></td>
    </tr>
  </table>

  <div style="font-size:11pt;font-weight:bold;color:#102147;margin-bottom:6px;">Question-by-Question Answer Sheet</div>
  <table class="q-table">
    <thead>
      <tr>
        <th style="width:6%;text-align:center;">#</th>
        <th style="width:32%;">Question / Word</th>
        <th style="width:27%;">Your Answer</th>
        <th style="width:27%;">Correct Answer</th>
        <th style="width:8%;text-align:center;">Marks</th>
      </tr>
    </thead>
    <tbody>
      {''.join(rows_html)}
    </tbody>
  </table>
</body>
</html>
"""


def generate_pdf(payload_path: str, out_pdf_path: str):
    with open(payload_path, 'r', encoding='utf-8') as f:
        data = json.load(f)
    story = pymupdf.Story(html=build_html(data))
    writer = pymupdf.DocumentWriter(out_pdf_path)
    mediabox = pymupdf.paper_rect('a4')
    where = mediabox + (28, 28, -28, -28)
    more = True
    while more:
        device = writer.begin_page(mediabox)
        more, _ = story.place(where)
        story.draw(device, None)
        writer.end_page()
    writer.close()


if __name__ == '__main__':
    if len(sys.argv) < 3:
        sys.exit(1)
    generate_pdf(sys.argv[1], sys.argv[2])
