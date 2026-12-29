<<<<<<< HEAD
# CMAT Test Admin Portal

Mentor-controlled test generation portal and proctored student exam platform with live Class Result analytics and per-student PDF result export.

## Repository Structure

```text
test-portal/
├── src/
│   ├── server.js              # Node.js HTTP API & static file server
│   └── db.js                  # SQLite schema (node:sqlite), migrations & seeding
├── scripts/
│   ├── parse_file.py          # Universal question & answer-key parser (PDF, DOCX, XLSX, CSV, TXT, JSON, HTML, Images)
│   ├── generate_result_pdf.py # PyMuPDF individual student Result Card PDF generator
│   └── ocr_win.ps1            # Windows OCR helper for scanned PDFs and images
├── public/
│   ├── index.html             # Mentor login gate, Test Admin & Class Result UI
│   ├── test.html              # Student registration & exam UI
│   ├── css/styles.css         # Shared editorial & exam styling
│   └── js/
│       ├── admin.js           # Mentor dashboard logic
│       └── test.js            # Student exam timer, palette, proctoring & sync logic
├── data/
│   ├── vocab_test3.json       # Reference dataset
│   └── portal.db              # SQLite database (auto-created, gitignored)
├── package.json
├── requirements.txt
└── .env.example
```

## Quick Start

```bash
npm run dev
```

- **Mentor Portal:** `http://localhost:3000/`
- **Student Test Link:** `http://localhost:3000/test/<TEST-CODE>`
=======
# TEST-Taking_-_Managing
>>>>>>> fcf8974f32f700e880ee44cdcd71142063c926aa
