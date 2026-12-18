# LMS Breakdown (v5.0.0)

![Logo LMS Breakdown](assets/icons/icon128.png)

Extension Manifest V3 cho Microsoft Edge / Google Chrome hỗ trợ tự động hoàn thành trọn bộ 3 chặng học tập (**Video → Bài đọc → Trắc nghiệm → Chuyển bài**) trên `lms-student.rikkei.edu.vn`, tích hợp sẵn **CORS bridge cho 9Router** và bảng theo dõi trực quan ngay trên trang.

---

## Demo

[![LMS Breakdown Demo (10s)](assets/demo.gif)](https://youtu.be/BBPf10vLkXY)

> [Xem video demo chi tiết trên YouTube](https://youtu.be/BBPf10vLkXY)

---

## Mới trong v5.0.0

- Popup và bảng ghim gom các tùy chọn vào nhóm thu gọn. Mở **Kho đáp án** để quét, nhập hoặc tải file JSON.
- Tiện ích lưu đáp án vào trình duyệt ngay trong lúc quét. Khi quét xong hoặc dừng với dữ liệu đã lưu, tiện ích xuất lại `Downloads/bin/answers.json`. Dùng **Tải Answers** để xuất theo yêu cầu.
- Bấm **Nhập JSON**, chọn file `answers.json` rồi xác nhận để gộp kho từ bản sao lưu hoặc máy khác. Khi một câu đã có trong kho trình duyệt, bản có thời gian cập nhật mới hơn được giữ lại.

- **Quét đề BTVN (.md)** từ popup hoặc bảng ghim. Mở danh sách BTVN của buổi hoặc chi tiết một bài, rồi bấm nút quét để tải đề về máy.
- Mỗi bài có một tệp Markdown trong `Downloads/btvn/`. Khi quét danh sách có nhiều bài, tiện ích tạo thêm `_Tong_hop_BTVN.md`. Dùng **Dừng quét đề** trên bảng ghim để dừng quét danh sách.
- Kho đáp án AI-Driven đi kèm có **396 câu thuộc 36 bài** ở các Session 01, 03, 05, 07, 11, 13, 15, 17 và 19. Để đóng gói một kho khác, đặt file xuất tại `src/data/answers.json` trước khi build.

## Tính năng chính

### 1. Chặng Video (Không tốn token AI)
- Tự gọi `POST /open` khi bài chưa có progress.
- Lấy toàn bộ câu hỏi trong video, gom các câu chưa đúng để **thử theo batch** (mỗi lượt 1 request, tối đa ~4 lượt cho câu 4 lựa chọn, hỗ trợ cả `MULTIPLE_CHOICE` bằng tổ hợp), tự chờ khi gặp `429 Too Many Requests`.
- Tự động gửi `{ answers: [], watchPercent: 100 }` để chốt `videoDone: true` và reload 1 lần duy nhất (`sessionStorage` guard) để mở khóa chặng tiếp theo.

### 2. Chặng Bài đọc (Reading)
- Tự động cuộn `iframe` (`/api/reading-html`) hoặc vùng đọc inline đạt **$\ge 90\%$** và ghi `localStorage` để mở khung câu hỏi.
- Trích xuất đầy đủ nội dung bài đọc (kết hợp `iframe.contentDocument`, `/api/reading-html`, dữ liệu API và DOM chính).
- Gom toàn bộ câu hỏi chưa đạt ($\lt 70/100$, kèm nhận xét chấm lần trước nếu có) gửi **1 request duy nhất** qua 9Router (prompt tiếng Anh tối ưu token, trả lời tiếng Anh chuẩn xác theo bài đọc).
- Tự chuyển từng tab `Câu 1..N` điền vào trình soạn thảo Tiptap (`.ProseMirror`), bấm **Nộp bài đọc** trên UI, chờ AI server chấm và tự bấm **Hoàn thành chặng →** khi đạt.

### 3. Chặng Trắc nghiệm (Quiz) & Cơ chế an toàn
- Tải toàn bộ câu hỏi từ `/v1/student/quizzes/<quizId>` kèm ngữ cảnh bài đọc của lesson, gửi **1 request duy nhất** lên 9Router.
- Tự động chuyển từng câu và **khớp trực tiếp nội dung đáp án** để tick chuẩn xác, không bị lệch khi LMS xáo trộn thứ tự câu hỏi và A/B/C/D.
- Bắt kết quả nộp bài qua `page-bridge.js` (`MAIN` world): khóa câu đã đúng, loại bỏ đáp án sai (`[EXCLUDED]`) khi làm lại.
- **Bảo vệ chống khóa 30 phút (2-fail guard)**: Nếu sai **2 lần liên tiếp** (hoặc chỉ còn 1 lượt cuối), extension tự động **TẮT chế độ tự chạy** và bật modal cảnh báo liệt kê câu sai / lịch sử lựa chọn để bạn quyết định **Để tôi tự làm** hay **AI thử nốt lượt cuối**.

### 4. Nghỉ 5 giây chuyển bài & Giao diện điều khiển
- **Modal đếm ngược 5 giây**: Sau khi hoàn thành bài học (đạt 100% Quiz), hiện vòng tròn đếm ngược 5s trước khi chuyển sang bài tiếp theo, cho phép bấm **Tạm dừng tự động** hoặc **Chuyển bài ngay**.
- **LMS Inspector (Sidebar bên trái)**: Chỉ hiện khi `Tự động chạy LMS` đang BẬT trên trang bài học; hiển thị trực tiếp câu hỏi + đáp án Video, nội dung bài đọc + câu trả lời + điểm AI, câu hỏi Quiz + đáp án + lý do. Có nút icon 3 gạch để đóng/mở và kéo thả vị trí tự do.
- **UI ghim trên trang LMS (`pinned-panel.js`) & Popup**: Cho phép bật/tắt tự chạy, bật/tắt CORS bridge tự động qua Background Service Worker (không cần chạy file Python proxy ngoài), nhập `Base URL` / `API Key` 9Router và `Sync` combo/model động. Toàn bộ UI chỉ kích hoạt trên `*://*.rikkei.edu.vn/*`.

---

## Cấu trúc thư mục (`F:\Build\lms-breakdown`)

```text
lms-breakdown/
├── manifest.json                 # Khai báo MV3, permissions và content scripts
├── README.md                     # Tài liệu hướng dẫn sử dụng
├── assets/icons/                 # Bộ icon 16, 32, 48, 128px
├── scripts/
│   ├── package_extension.py      # Đóng gói ZIP theo phiên bản trong manifest.json
│   └── console/                  # Bản script chạy lẻ qua DevTools Console (tham khảo)
└── src/
    ├── background/
    │   └── background.js         # 9Router CORS proxy, sync models, inject tab sẵn
    ├── data/answers.json         # Kho đáp án đóng gói
    ├── content/
    │   ├── page-bridge.js        # MAIN world fetch hook (/video, /reading, /quiz)
    │   ├── lms-shared.js         # Helpers chung, API, phát hiện chặng, chuyển bài
    │   ├── lms-inspector.js      # Sidebar theo dõi + modal 2-fail guard + countdown 5s
    │   ├── lms-video.js          # Tự động chặng Video (0-AI batch retry)
    │   ├── lms-reading.js        # Tự động chặng Bài đọc (90% + 9Router + Tiptap)
    │   ├── lms-quiz.js           # Tự động chặng Quiz (anti-shuffle + 2-fail guard)
    │   ├── lms-assignment.js     # Quét đề BTVN và xuất Markdown
    │   ├── auto-runner.js        # Vòng lặp điều phối tự động
    │   └── pinned-panel.js       # Bảng điều khiển ghim trên trang LMS
    └── popup/
        ├── popup.html            # Giao diện popup chính
        ├── popup.css
        └── popup.js
```

---

## Hướng dẫn cài đặt & sử dụng

### Bước 1: Cài đặt Extension
1. Tải [lms-breakdown-v5.0.0.zip](https://github.com/personal3103/lms-breakdown/releases/download/v5.0.0/lms-breakdown-v5.0.0.zip) và giải nén vào một thư mục cố định.
2. Mở Microsoft Edge (`edge://extensions/`) hoặc Google Chrome (`chrome://extensions/`), rồi bật **Developer mode**.
3. Bấm **Load unpacked** và chọn thư mục chứa `manifest.json`. Nếu tiện ích đã được cài từ chính thư mục đó, bấm **Reload**. Tải lại tab LMS đang mở.

Để giữ đáp án đã quét trong một bản cài cũ, cập nhật chính thư mục đang được Edge hoặc Chrome dùng, rồi bấm **Reload**. Sau đó dùng **Kho đáp án → Tải Answers** nếu cần chuyển kho sang bản cài ở thư mục khác.

### Bước 2: Cấu hình 9Router khi cần dùng AI
1. Đảm bảo **9Router Proxy** đang chạy trên máy (mặc định `http://localhost:20128/v1`).
2. Bấm icon **LMS Breakdown** trên thanh công cụ trình duyệt:
   - Kiểm tra **9Router Base URL** và nhập **API Key 9Router**.
   - Bấm **Sync** để tự động tải danh sách combo/model từ `/v1/models`.
   - Bật **Bật CORS tự động** để gọi 9Router qua background worker mà không cần chạy script proxy ngoài.
   - (Tùy chọn) Bật **Ghim UI trên trang LMS** hoặc bấm icon ghim trên popup để giữ bảng điều khiển nổi trên trang `rikkei.edu.vn`.

### Bước 3: Chạy tự động trên LMS
1. Mở một bài học bất kỳ trên `https://lms-student.rikkei.edu.vn/.../lessons/...`.
2. Bật công tắc **Tự động chạy LMS** (trong popup hoặc bảng ghim).
3. Sidebar **LMS Inspector** bên trái sẽ tự động mở để bạn theo dõi từng câu hỏi, đáp án và điểm số qua các chặng **Video → Bài đọc → Quiz**.
4. Khi hoàn thành bài học, đợi vòng tròn đếm ngược **5 giây** (hoặc bấm **Chuyển bài ngay** / **Tạm dừng tự động**).

---

## Đóng gói phát hành (`.zip`)

```powershell
python scripts/package_extension.py
```

Lệnh trên sẽ tạo tệp `lms-breakdown-v5.0.0.zip` tại thư mục gốc dự án.
