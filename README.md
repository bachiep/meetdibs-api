# MeetDibs – Smart Meeting Room Booking Platform

> Đặt phòng không trùng lịch — giữ chỗ đúng lúc, giải phóng phòng thông minh.

MeetDibs là nền tảng đặt phòng họp nội bộ, giải quyết hai vấn đề: đặt trùng phòng/thiết bị và phòng bị giữ nhưng không ai dùng.

**Trạng thái:** đang khởi tạo, chưa có phiên bản chạy được.

## Tính năng dự kiến cho MVP

- Đặt phòng kèm thiết bị, chặn đặt trùng ngay ở tầng cơ sở dữ liệu
- Tìm phòng trống và gợi ý phòng theo số người, thiết bị
- Mời người tham dự và thông báo qua email
- Cập nhật trạng thái phòng theo thời gian thực
- Check-in/check-out bằng mã QR, tự nhả phòng khi không ai đến
- Phân quyền quản trị viên, người đặt lịch, người tham dự

## Công nghệ

| Thành phần | Lựa chọn | Lý do chính |
|---|---|---|
| Backend | NestJS (TypeScript) | Module và DI rõ ràng, cùng ngôn ngữ với frontend |
| Frontend | React + Vite | Ứng dụng tương tác sau đăng nhập, không cần SSR |
| Cơ sở dữ liệu | PostgreSQL 18 | `EXCLUDE` constraint chặn hai lịch chồng giờ |
| Realtime | WebSocket (Socket.IO) | Đẩy trạng thái theo phòng, tự kết nối lại |

## Kiến trúc

```mermaid
flowchart LR
  U[Trình duyệt] -->|HTTPS / WebSocket| N[Reverse proxy]
  N --> F[Frontend tĩnh]
  N --> B[Backend NestJS]
  B --> D[(PostgreSQL 18)]
  B --> M[Dịch vụ email]
```

## Cách chạy

Sẽ bổ sung khi có khung ứng dụng và Docker Compose.

## Đóng góp

Xem [CONTRIBUTING.md](CONTRIBUTING.md).
