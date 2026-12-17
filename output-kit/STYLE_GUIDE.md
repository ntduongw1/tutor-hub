# STYLE_GUIDE — Chuẩn trình bày học liệu DOCX/OMML (Tutor Hub)

Tài liệu này là nguồn chuẩn duy nhất cho mọi bài soạn `.md` đưa qua `output-kit/build-doc.py`. Không đặt thông tin cá nhân vào template hay mã nguồn công khai.

## 1. Trang in, font chữ & bảo mật header

| Thuộc tính | Giá trị chuẩn | Nơi thực thi |
|---|---|---|
| Khổ giấy & lề | A4 (`21,0 × 29,7 cm`), lề 4 cạnh `2,0 cm` | `output-kit/reference.docx` |
| Font văn bản | `Times New Roman`, `12 pt`, giãn dòng `1,15`, màu `#1A1A1A` | `output-kit/reference.docx` |
| Công thức Toán | Word Equation gốc (OMML), font `Cambria Math` | Pandoc + `build-doc.py` |
| Header (phải) | `10 pt`, màu `#64748B`, gạch chân mảnh `#CBD5E0` | `data/output-config.json` -> `{{HEADER_TEXT}}` |
| Footer (giữa) | `Trang PAGE / NUMPAGES`, `10 pt`, màu `#64748B` | `output-kit/reference.docx` |

- **Bảo mật Header:** Chuỗi thật (tên, SĐT/Zalo) chỉ lưu tại `data/output-config.json` (đã có trong `.gitignore`). Không hardcode vào `.md`, `reference.docx`, hay script public.

## 2. Cấu trúc thư mục & đặt tên

- Nguồn soạn thảo & ảnh minh họa: `<materialDir>\Bai_Soan\sources\YYYY-MM-DD_<loai>_<slug>.md`
- Đầu ra DOCX cặp HS/GV: `<materialDir>\Bai_Soan\docx\YYYY-MM-DD_<loai>_<slug>-HS.docx` và `-GV.docx`
- Giá trị `<loai>` hợp lệ: `buoi` | `chuyende` | `de`. `slug` dùng chữ thường ASCII không dấu nối bằng `-`.
- Tuyệt đối không sửa, đổi tên hay di chuyển tài liệu gốc của học sinh ngoài `Bai_Soan\`.

## 3. YAML Frontmatter & 3 loại học liệu

Mọi file `.md` bắt buộc mở đầu bằng YAML frontmatter đầy đủ 6 khóa `title`, `type`, `date` (`YYYY-MM-DD`), `slug`, `student`, `subject` (có thể thêm `duration`).

| Loại (`type`) | Mục đích | Đề mục bắt buộc trước `<!-- ANSWER_KEY -->` | Đề mục sau `<!-- ANSWER_KEY -->` | Mẫu chuẩn |
|---|---|---|---|---|
| `buoi` | Buổi học 90–120 phút, bám sát `gaps` đang mở | Lý thuyết (`Lý thuyết` / `Trọng tâm` / `Kiến thức`) + Bài tập (`Bài tập` / `Thực hành` / `Luyện tập`) | `Đáp án` / `Lời giải` / `Hướng dẫn` | `output-kit/templates/buoi.md` |
| `chuyende` | Chuyên đề / ôn thi trọn bộ 1–3 buổi | Lý thuyết + Phương pháp (`Phương pháp` / `Dạng` / `Ví dụ`) + Bài tập | `Lời giải` / `Đáp án` | `output-kit/templates/chuyende.md` |
| `de` | Đề kiểm tra / thi thử tính giờ | Hướng dẫn (`> **Lưu ý:**`) + Đề bài (`Phần` / `Trắc nghiệm` / `Tự luận` / `Đề bài`) | `Đáp án` / `Biểu điểm` | `output-kit/templates/de.md` |

## 4. Quy ước Markdown để hậu xử lý OOXML hoạt động đúng

- **Khung hộp Lý thuyết & Lưu ý:** Dùng blockquote `>`. Đoạn mở đầu bằng `> **Lưu ý:**`, `> **Chú ý:**`, `> **Cảnh báo:**` nhận khung vàng hổ phách (`#FFFBEB` / viền trái `#D97706`); mọi blockquote còn lại (như `> **Lý thuyết:**`) nhận khung xanh dương nhạt (`#F4F7FA` / viền trái `#2B6CB0`).
- **Chống rớt tiêu đề câu sang trang sau (`w:keepNext`):** Bắt đầu mỗi mục hỏi bằng đúng tiền tố `**Câu 1.**`, `**Bài 1.**`, `**Ví dụ 1.**`, `**Dạng 1.**`, hoặc `**Phần I.**` (kết thúc bằng dấu `.`, `:`, hoặc `)`).
- **Bảng biểu (`w:cantSplit`):** Dùng Markdown pipe table; script tự thêm viền `#CBD5E0`, lề ô, chống cắt đôi dòng và lặp dòng tiêu đề ở trang mới.
- **Công thức LaTeX:** Inline dùng `$...$` (không có khoảng trắng sát bên trong dấu `$`), display dùng block `$$ ... $$` trên dòng riêng. Số thập phân tiếng Việt trong công thức viết `0{,}5`; đơn vị viết `\text{ cm}`, `\text{ m}`.
- **Tách bản HS/GV:** Đặt đúng 1 mốc `<!-- ANSWER_KEY -->` giữa phần đề bài và phần đáp án. Bản `-GV.docx` tự chèn ngắt trang trước phần đáp án.

## 5. Hình vẽ minh họa (Matplotlib)

- Khi cần hình học phẳng, đồ thị hàm số hoặc sơ đồ bài toán thực tế, tạo ảnh PNG `300 DPI` bằng các hàm trong `output-kit/fig_helpers.py` (`setup_figure`, `draw_coordinate_axes`, `draw_point`, `draw_segment`, `draw_right_angle`, `draw_circle`, `save_figure`).
- Lưu ảnh ngay tại `<materialDir>\Bai_Soan\sources\` và chèn bằng đường dẫn tương đối `![Mô tả ngắn](ten-hinh.png)`. Script tự căn giữa ảnh và co tỷ lệ không vượt quá `15,5 cm × 20,0 cm`.

## 6. Quy ước sư phạm (rút từ học liệu đã dạy)

- **Tóm tắt đọc nhanh:** Phần lý thuyết mở đầu gọn trong 1 trang (mục tiêu đọc 5 phút), ưu tiên bảng tóm tắt công thức và các bước nhận dạng dạng bài.
- **Nhắc lỗi hay gặp:** Đưa trực tiếp các lỗi trong `mistakes` / `gaps` của học sinh vào hộp `> **Lưu ý:**` (ví dụ: ghi rõ xét tam giác vuông nào, điều kiện xác định, kết luận sau mỗi ý).
- **Phân tầng & thời gian:** Ghi chú mức độ hoặc thời gian gợi ý ở mỗi phần/bài (ví dụ `*(Cơ bản)*`, `*(Vận dụng)*`, `*(2,0 điểm)*`) và giữ kết quả chính xác (căn, phân số) ở bước trung gian trước khi làm tròn.
