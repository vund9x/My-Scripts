# My Scripts

Tổng hợp các script cá nhân dùng với Tampermonkey/Stylus để cải thiện trải nghiệm xem video và duyệt VOZ.

## Thành phần

### 1) [Maximize Video.user.js](browser/scripts/Maximize%20Video.user.js)
- Mở rộng video theo kiểu "web fullscreen" trên nhiều website.
- Tự nhận diện player phổ biến (YouTube, Bilibili, Twitch, v.v.).
- Hỗ trợ Picture-in-Picture (PiP).
- Phím tắt mặc định:
  - `Esc`: Bật/tắt maximize.
  - `F2`: Bật/tắt PiP.

### 2) [Handlers Helper for Chromium.user.js](browser/scripts/Handlers%20Helper%20for%20Chromium.user.js)
- Userscript hỗ trợ kéo thả hoặc click liên kết để stream trực tiếp bằng trình phát ngoại vi qua giao thức tùy biến (mpv://).
- Hỗ trợ gửi link stream trực tiếp, IPTV, hoặc mở qua Youtube-DL (ytdl).
- Tích hợp với `protocol_hook.lua` (file này hiện được lưu trong folder `BAK`).

### 3) [Voz Super Script.user.js](browser/scripts/Voz%20Super%20Script.user.js)
- Dùng cho `https://voz.vn/t/*` và `https://voz.vn/direct-messages/*`.
- Tính năng:
  - Hiện ngày tham gia (Join Date).
  - Hiện trạng thái nick KIA.
  - Đánh dấu chủ thớt (OP).
  - Hiện Reaction Score.
- Có menu bật/tắt từng tính năng trong Tampermonkey/Violentmonkey.

### 4) [Duolingo Progress Tracker.user.js](browser/scripts/Duolingo%20Progress%20Tracker.user.js)
- Dùng cho `https://www.duolingo.com/*` và `https://preview.duolingo.com/*`.
- Tính năng:
  - Hiển thị widget nổi (glassmorphism mờ đẹp mắt) ở góc màn hình để theo dõi tiến trình (Cửa, Phần, Bài).
  - Hỗ trợ kéo thả widget tự do để thay đổi vị trí và ghi nhớ tọa độ.
  - Tự động tăng số Bài học khi hoàn thành bài học thông qua bộ chặn fetch session API.
  - Quét trang `/learn` và gợi ý đồng bộ Cửa (Section) và Phần (Unit) khi phát hiện chênh lệch.
  - Hỗ trợ thu gọn thành badge nhỏ hoặc bấm điều chỉnh tay qua nút +/- và nhập số trực tiếp.

### 5) [VozImg.css](browser/styles/VozImg.css)
- UserStyle cho VOZ (Stylus).
- Tự căn ảnh liền kề gọn hơn, ẩn các `<br>` thừa giữa ảnh.
- Giới hạn chiều cao ảnh lớn để dễ đọc topic.
- Tối ưu hiển thị ảnh/nhúng từ Flickr.

### 6) [update-dockers.sh](system/shell/update-dockers.sh)
- Script bash tự động sao lưu cấu hình (`docker-compose.yml`, `.env`) và cập nhật các service Docker Compose (như AdGuard Home, Nginx Proxy Manager).
- Tự động dọn dẹp các image rác (dangling) sau khi cập nhật thành công.

## Cài đặt

## Yêu cầu
- Trình duyệt Chromium/Firefox.
- Tiện ích:
  - Tampermonkey hoặc Violentmonkey (cho các file `.user.js`).
  - Stylus (cho các file `.css`).
- Hệ điều hành Linux / Bash shell (đối với `.sh` script).

## Cách dùng

### Đối với Browser Scripts/Styles:
1. Mở Tampermonkey hoặc Violentmonkey, tạo script mới và sao chép nội dung của các file tương ứng:
   - [Maximize Video.user.js](browser/scripts/Maximize%20Video.user.js)
   - [Handlers Helper for Chromium.user.js](browser/scripts/Handlers%20Helper%20for%20Chromium.user.js)
   - [Voz Super Script.user.js](browser/scripts/Voz%20Super%20Script.user.js)
   - [Duolingo Progress Tracker.user.js](browser/scripts/Duolingo%20Progress%20Tracker.user.js)
2. Mở Stylus, tạo style mới và sao chép nội dung:
   - [VozImg.css](browser/styles/VozImg.css)
3. Lưu lại và tải lại trang web để áp dụng.

### Đối với System Shell Scripts:
1. Phân quyền thực thi: `chmod +x system/shell/update-dockers.sh`
2. Chạy script để tự động cập nhật Docker: `./system/shell/update-dockers.sh`

## Nguồn tham khảo
- Maximize Video Improve:
  - https://greasyfork.org/en/scripts/495077-maximize-video-improve
- VOZ script/community:
  - https://github.com/megai2k14/voz

## Ghi chú
- Đây là bản tùy biến cá nhân để phù hợp nhu cầu sử dụng thực tế.
- Vui lòng tôn trọng tác giả gốc ở các nguồn tham khảo bên trên.
