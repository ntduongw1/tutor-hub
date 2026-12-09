# AGENT_WORKFLOW — Hướng dẫn vận hành cho AI Agent (Tutor Hub)

Tài liệu này quy định ranh giới dữ liệu, quyền ghi và chuẩn xuất học liệu khi AI Agent hỗ trợ soạn bài hoặc phân tích buổi học từ Tutor Hub.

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
  - Không đổi tên, di chuyển, chỉnh sửa hoặc xóa bất kỳ thư mục hay file tài liệu gốc nào trong thư mục tài liệu gốc (thư mục cha của `_tutor_hub`).

## 3. Hai chế độ xuất học liệu

### Chế độ A: `Gọn` (Soạn buổi thường)
- Mục tiêu: gọn nhẹ, thực chiến cho 1 buổi học 90–120 phút.
- Cấu trúc đề xuất:
  1. Tóm tắt trọng tâm lý thuyết / công thức cần nhớ (tối đa 1 trang).
  2. Hệ thống bài tập phân mức (Cơ bản -> Vận dụng, ưu tiên vá các `gaps` đang `open`).
  3. Đáp án ngắn + gợi ý bước then chốt để gia sư chấm nhanh.

### Chế độ B: `Trọn bộ` (Soạn chuyên đề / Ôn thi)
- Trình bày đầy đủ theo chuẩn học liệu chuyên đề / ôn thi (tóm tắt lý thuyết, phương pháp giải, bài tập phân tầng từ cơ bản đến nâng cao, lời giải chi tiết).
- Quy trình tạo file chuẩn:
  - **Xuất PDF**: dựng **HTML + KaTeX** (render công thức toán sắc nét, căn lề chuẩn in A4, `break-inside: avoid` cho khối bài/hộp công thức) rồi render sang PDF bằng **headless Microsoft Edge hoặc Google Chrome** (`--headless --print-to-pdf`).
  - **Xuất DOCX**: dùng **Python `python-docx`** để tạo file `.docx` có style tiêu đề, bảng, đánh số câu rõ ràng để gia sư có thể chỉnh tay khi cần.

## 4. Checklist kiểm tra Toán học & Trình bày trước khi giao

- [ ] **Ký hiệu Toán**: nhất quán `$ ... $` (inline) và `$$ ... $$` (display) trong HTML/KaTeX; không để sót thẻ LaTeX lỗi hoặc dấu ngoặc thiếu cặp.
- [ ] **Unicode tiếng Việt**: kiểm tra không lỗi font / mất dấu UTF-8 ở cả HTML, PDF và DOCX.
- [ ] **Ngắt trang & Bố cục**: đề bài không bị cắt đôi vô lý giữa trang (dùng `break-inside: avoid` cho từng câu/khung).
- [ ] **Độ chính xác lời giải**: tự kiểm tra lại nghiệm, điều kiện xác định, dấu bất đẳng thức và đáp số cuối cùng của từng bài.
- [ ] **Khớp lộ trình & lỗ hổng**: bài tập có nhắm đúng `gaps` đang `open` và đúng mức `mastery` hiện tại trong `roadmap`.
