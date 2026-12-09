# Tutor Hub

Ứng dụng web cục bộ (local-first) giúp gia sư quản lý hồ sơ học sinh, lịch sử buổi học, học phí, lộ trình chuyên đề, lỗ hổng kiến thức và dựng prompt cho AI Agent.

## Yêu cầu

- **Node.js v24+** (chạy thuần bằng thư viện chuẩn của Node, **0 dependency ngoài**).

## Cách chạy

```bash
node server.mjs
```

Hoặc trên Windows, chạy `start.bat` để khởi động server và tự mở trình duyệt tại `http://127.0.0.1:4310`.

Biến môi trường tùy chọn:
- `PORT`: cổng lắng nghe (mặc định `4310`, bind cố định `127.0.0.1`).
- `DATA_DIR`: thư mục lưu dữ liệu JSON (mặc định `data/`).

## Kiểm thử

```bash
node --test tests/*.test.mjs
```

## Dữ liệu & Tài liệu

- `data/` (`data/students/`, `data/backups/`, `data/corrupted/`): được tự động tạo khi chạy và đã nằm trong `.gitignore` để giữ riêng tư hồ sơ học sinh.
- Thư mục tài liệu nguồn (`profile.materialDir`) được quét **chỉ đọc** tương đối từ thư mục cha của `_tutor_hub`.
- Xem thêm quy ước tích hợp AI Agent tại [AGENT_WORKFLOW.md](AGENT_WORKFLOW.md).
