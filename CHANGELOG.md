# Changelog

All notable changes to Tutor Hub are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Add unified Markdown-to-DOCX/OMML build pipeline in `output-kit/build-doc.py` with fail-closed pre-build lint, Pandoc OMML rendering, XML post-processing, post-build QA gate, and rollback-safe pair replacement for `-HS.docx` and `-GV.docx`.
- Add `output-kit/reference.docx`, `output-kit/generate-reference.py`, `output-kit/STYLE_GUIDE.md`, `output-kit/output-config.example.json`, and templates (`buoi.md`, `chuyende.md`, `de.md`) for lesson, topic, and exam authoring.
- Add `output-kit/fig_helpers.py` for 300 DPI Matplotlib mathematical diagrams scoped by default to `.../Bai_Soan/sources/`.
- Add `npm run test:py` and `tests/test_build_doc.py` covering pre-build lint, OOXML structure, HS/GV separation, rollback, and PII checks.
- Add `authored` vs `original` file grouping in `lib/scanner.mjs` and the student material picker, plus the 4th prompt mode (`exam`) and `materialDir` guard in `public/app.js`.

### Changed
- Update `AGENT_WORKFLOW.md` and `README.md` to document the 3-mode DOCX/OMML workflow, private `data/output-config.json` header config, and Python test command.
- Ignore Windows shortcuts (`*.lnk`) and Python bytecode caches (`__pycache__/`, `*.py[cod]`) in `.gitignore`.

### Fixed
- Return consistent 4-tuples and abort early on malformed XML inside `_inspect_single_docx`, and scan contiguous non-math runs per paragraph in `_non_math_texts` to catch split raw LaTeX leaks.
- Strip trailing slashes from `materialDir` when formatting selected file paths in `buildPrompt`, and remove unused helper/import symbols in `output-kit/`.

## [1.0.0] - 2026-12-10

### Added
- Initial Tutor Hub local web app for student profiles, roadmap, open gaps, quick/detailed session logs, material scanning, and prompt generation.
- Manual tuition adjustments ledger and UI.

### Fixed
- Enforce locked student list reads, Windows reserved ID blocking, numeric amount/rate validation, and hidden adjustment input validation.
