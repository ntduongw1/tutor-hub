# AGENT_WORKFLOW — Hướng dẫn vận hành cho AI Agent (Tutor Hub)

Tài liệu này quy định ranh giới dữ liệu, quyền ghi và chuẩn xuất học liệu DOCX/OMML khi AI Agent hỗ trợ phân tích buổi học hoặc soạn bài từ Tutor Hub.

## 1. Đầu vào bắt buộc

1. **Hồ sơ học sinh (JSON)**: `data/students/<id>.json` (hoặc payload được dán từ nút **Copy Prompt** trong Tutor Hub).
2. **Tài liệu nguồn được tick chọn**: các file `.pdf`, `.docx`, `.doc`, `.ppt`, `.pptx`, `.jpg`, `.jpeg`, `.png`, `.webp` nằm trong thư mục `profile.materialDir` của học sinh (được liệt kê trong prompt).

## 2. Quyền đọc / ghi (BẮT BUỘC TUÂN THỦ)

- **ĐƯỢC PHÉP cập nhật**: chỉ `roadmap` và `gaps`.
  - **Ưu tiên 1 (qua HTTP API — single-writer):** Khi server đang chạy (`http://127.0.0.1:4310`), gửi `PUT /api/students/<id>` kèm `expectedUpdatedAt` (lấy từ `meta.updatedAt` hoặc từ prompt) và trường `roadmap` / `gaps` mới để backend tự kiểm tra schema, chống xung đột `409` và xoay vòng backup.
  - **Phương án dự phòng (chỉ khi server local không chạy):** Ghi trực tiếp vào `data/students/<id>.json`, **BẮT BUỘC**:
    1. Tạo bản sao lưu (backup) của file hiện tại vào `data/backups/<id>/` trước khi ghi đè.
    2. Cập nhật `meta.updatedAt` sang ISO timestamp hiện tại (UTC) và ghi nguyên tử (qua file `.tmp` rồi `rename`).
    3. Giữ nguyên cấu trúc schema (`meta`, `profile`, `roadmap`, `gaps`, `sessions`, `payments`) và các giá trị enum hợp lệ.
- **TUYỆT ĐỐI KHÔNG**:
  - Không thêm, sửa, xóa `sessions` hoặc `payments` (chỉ gia sư thao tác trên UI/API).
  - Không đổi tên, di chuyển, chỉnh sửa hoặc xóa bất kỳ thư mục hay file tài liệu gốc nào trong thư mục tài liệu gốc (ngoài `Bai_Soan\` khi xuất bài soạn mới).

## 3. Ba chế độ xuất học liệu (Pipeline Markdown -> DOCX/OMML)

Mọi học liệu xuất ra đều đi qua pipeline hợp nhất trong `output-kit/`, tuân thủ `output-kit/STYLE_GUIDE.md` và tách tự động 2 bản **Học sinh (`-HS.docx`)** và **Giáo viên (`-GV.docx`)** với Word Equation gốc (OMML, `Cambria Math`).

- **Vị trí lưu nguồn & ảnh minh họa:** `<materialDir>\Bai_Soan\sources\YYYY-MM-DD_<loai>_<slug>.md` (ảnh vẽ bằng `output-kit/fig_helpers.py` lưu cùng thư mục `sources\`).
- **Vị trí lưu DOCX đầu ra:** `<materialDir>\Bai_Soan\docx\YYYY-MM-DD_<loai>_<slug>-HS.docx` và `-GV.docx`.
- **Bảo mật Header:** File `data/output-config.json` (bị gitignore) chứa `headerText` cá nhân; tuyệt đối không hardcode tên/SĐT vào file `.md`, `reference.docx` hay mã nguồn public.

### Chế độ A: `buoi` — Soạn buổi thường (Gọn)
- **Mẫu chuẩn:** `output-kit/templates/buoi.md`
- **Mục tiêu:** gọn nhẹ, thực chiến cho 1 buổi học 90–120 phút, ưu tiên vá các `gaps` đang `open` và chủ đề `Cần ôn lại` / `Đang học`.
- **Cấu trúc bắt buộc:** YAML frontmatter (`type: buoi`) -> `## I. Trọng tâm lý thuyết` (tối đa ~1 trang, có hộp `> **Lý thuyết:**` và `> **Lưu ý:**`) -> `## II. Bài tập thực hành` -> `<!-- ANSWER_KEY -->` -> `## III. Đáp án & Gợi ý chấm nhanh`.

### Chế độ B: `chuyende` — Soạn chuyên đề / Ôn thi (Trọn bộ)
- **Mẫu chuẩn:** `output-kit/templates/chuyende.md`
- **Mục tiêu:** hệ thống hóa đầy đủ 1 chuyên đề trọng tâm trong 1–3 buổi hoặc ôn thi học kì / chuyển cấp.
- **Cấu trúc bắt buộc:** YAML frontmatter (`type: chuyende`) -> `## I. Tóm tắt lý thuyết & Công thức cốt lõi` -> `## II. Phương pháp giải & Ví dụ minh họa` -> `## III. Bài tập tự luyện phân mức` -> `<!-- ANSWER_KEY -->` -> `## IV. Lời giải chi tiết & Đáp án`.

### Chế độ C: `de` — Soạn đề kiểm tra / Thi thử
- **Mẫu chuẩn:** `output-kit/templates/de.md`
- **Mục tiêu:** mô phỏng đề kiểm tra định kỳ hoặc đề thi thử có giới hạn thời gian và thang điểm rõ ràng.
- **Cấu trúc bắt buộc:** YAML frontmatter (`type: de`) -> `> **Lưu ý:**` hướng dẫn làm bài -> `## Phần I. Trắc nghiệm` / `## Phần II. Tự luận` (hoặc mục đề bài phù hợp cấu trúc đề) -> `<!-- ANSWER_KEY -->` -> `## Đáp án & Biểu điểm chấm chi tiết`.

### Lệnh build chuẩn (fail-closed)
```bash
python output-kit/build-doc.py "<path-to-student-materialDir>\Bai_Soan\sources\YYYY-MM-DD_<loai>_<slug>.md"
```
Script tự chạy Pre-build Lint -> Pandoc OMML (vào thư mục tạm) -> hậu xử lý XML (`headerText`, `Cambria Math`, `w:keepNext`, `w:cantSplit`, khung hộp, kích thước ảnh) -> Post-build QA Gate, và chỉ ghi đè cặp `-HS.docx` / `-GV.docx` đích khi cả 2 đều đạt kiểm tra cấu trúc và tách đáp án tự động.

## 4. Checklist kiểm tra trước khi bàn giao

- [ ] **Pipeline Gate (exit code 0):** `output-kit/build-doc.py` pass cả Pre-build Lint và Post-build QA Gate (đủ ảnh nhúng, có `<m:oMath>`, không phát hiện mẫu LaTeX thô hay khối đáp án/biểu điểm rò rỉ trước mốc `<!-- ANSWER_KEY -->`, header được chèn đúng từ `data/output-config.json`), kết hợp rà soát nhanh bản `-HS.docx` bằng mắt trước khi gửi học sinh.
- [ ] **Bảo mật thông tin:** Không có tên thật/SĐT cá nhân trong file `.md` nguồn hay mã public của `output-kit/`.
- [ ] **Độ chính xác Toán học:** Tự kiểm tra lại nghiệm, điều kiện xác định, dấu bất đẳng thức, đơn vị đo và đáp số từng câu trước khi giao.
- [ ] **Khớp lộ trình & lỗ hổng:** Nội dung bài tập bám đúng `gaps` đang `open`, lỗi sai ở `sessions` gần nhất và mức `mastery` hiện tại trong `roadmap`.
- [ ] **Giữ nguyên tài liệu gốc:** Không chỉnh sửa hay di chuyển file nào ngoài `Bai_Soan\`.
