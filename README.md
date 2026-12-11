# LMS Breakdown (Extension Manifest V3)

Extension tự động hoàn thành 3 chặng trên `lms-student.rikkei.edu.vn` (**Video -> Bài đọc -> Trắc nghiệm -> Chuyển bài**) qua 9Router AI, tích hợp sẵn CORS bridge trong background service worker và bảng điều khiển ghim mọi trang.

## Cấu trúc dự án (`F:\Build\lms-breakdown`)

- `manifest.json`: Cấu hình Manifest V3.
- `src/background/background.js`: Service worker proxy cho 9Router (không cần chạy file Python CORS ngoài), đồng bộ combo/model và tự inject vào tab đang mở.
- `src/content/`:
  - `page-bridge.js`: Hook fetch ở `MAIN` world để bắt kết quả chấm bài.
  - `lms-shared.js`: Helpers API, AI, phát hiện chặng và pill trạng thái.
  - `lms-video.js`: Logic gốc phần Video (giải câu hỏi video + Chốt Video Done 100%).
  - `lms-reading.js`: Logic gốc phần Bài đọc (scroll 90%, trích xuất DOM/iframe, AI 1 request, điền Tiptap, nộp bài).
  - `lms-quiz.js`: Logic gốc phần Trắc nghiệm (lấy đề + ngữ cảnh bài đọc, AI 1 request, tự tick đáp án chống shuffle, loại đáp án sai & tự retry `Làm lại`).
  - `auto-runner.js`: Điều phối tự động theo chặng đang mở.
  - `pinned-panel.js`: UI bật/tắt, nhập API Key, Sync model và ghim nổi trên mọi trang.
- `src/popup/`: Popup điều khiển extension.
- `scripts/console/`: Lưu các script chạy lẻ qua DevTools Console để tham khảo/test riêng.
- `scripts/package_extension.py`: Đóng gói thành file `.zip` (`python scripts/package_extension.py`).

## Cài đặt vào Edge / Chrome

1. Mở `edge://extensions/` (hoặc `chrome://extensions/`).
2. Bật **Developer mode**.
3. Chọn **Load unpacked** -> trỏ tới thư mục `F:\Build\lms-breakdown`.
