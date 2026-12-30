# MeetDibs API

> Đặt phòng không trùng lịch — giữ chỗ đúng lúc, giải phóng phòng thông minh.

MeetDibs là nền tảng đặt phòng họp nội bộ, giải quyết hai vấn đề: đặt trùng phòng/thiết bị và phòng bị giữ nhưng không ai dùng.

Repo này là **backend**: API, database và migration. Giao diện ở repo [meetdibs-web](https://github.com/bachiep/meetdibs-web).

**Trạng thái:** đã có đăng nhập, phân quyền, quản lý phòng, thiết bị và nội quy, tìm phòng trống, đặt phòng kèm thiết bị, xem lịch. Chưa có sửa, hủy cuộc họp, check-in và thông báo.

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
  N --> F[Giao diện: meetdibs-web]
  N --> B[API: repo này]
  B --> D[(PostgreSQL 18)]
  B --> M[Dịch vụ email]
```

## Cấu trúc mã nguồn

```text
src/
  main.ts, app.ts   Khởi động và ghép các module
  platform/         Nền chung: cấu hình, database, HTTP, lỗi, kiểm tra sức khỏe
  identity/         Đăng nhập, phiên, người dùng, vai trò, nhật ký đổi quyền
  catalog/          Phòng, thiết bị, hướng dẫn, nội quy
  booking/          Tìm phòng, đặt phòng, lịch, đổi trạng thái phòng và thiết bị
  cli/              Lệnh chạy tay: migrate, tạo quản trị viên, dữ liệu mẫu, OpenAPI
  seed/             Dữ liệu mẫu
migrations/         Thay đổi database, đánh số tăng dần, chỉ thêm tệp mới
test/               Chia thư mục như src, chạy trên PostgreSQL thật
```

- Các module chỉ gọi một chiều: `booking` → `catalog` → `identity` → `platform`. ESLint chặn chiều ngược lại (`moduleUses` trong `eslint.config.js`).
- Module chỉ ghi vào bảng của mình. Module khác được đọc, hoặc gọi hàm của module sở hữu để ghi.
- Trong một module: `*.controller.ts` nhận yêu cầu và khai báo quyền; các tệp còn lại chứa quy tắc nghiệp vụ và câu truy vấn.

## Cách chạy

Cần Docker. Chép `.env.example` thành `.env`, thay các giá trị `change-me` (mật khẩu chỉ gồm chữ và số vì nằm trong URL).

### Chạy API bằng Docker

```sh
docker compose up -d --build --wait
docker compose exec api node dist/cli/create-admin.js
```

API ở http://localhost:3000. Lệnh thứ hai hỏi thông tin quản trị viên đầu tiên và chỉ cần chạy một lần.
Muốn dùng trên trình duyệt thì chạy tiếp repo `meetdibs-web`, rồi mở http://localhost:8080.

Muốn có sẵn phòng, người dùng và lịch họp giả để thử (không chạy được khi `NODE_ENV=production`):

```sh
docker compose exec api node dist/cli/seed.js
```

Đăng nhập bằng `admin@meetdibs.test`; mật khẩu chung của các tài khoản mẫu ở `src/seed/seed.ts`. Khi phát triển thì dùng `npm run db:seed`.

### Phát triển

Cần thêm Node 24 (từ 24.7). API bằng Docker cũng dùng cổng 3000, nên tắt nó trước: `docker compose stop api`.

```sh
npm ci
npm run db:up         # chỉ bật database
npm run db:migrate
npm run dev
```

### Kiểm tra

```sh
npm run db:test:up    # database riêng cho test, nằm trong bộ nhớ
npm test
npm run lint
npm run typecheck
npm run db:types:check
```

Đổi migration thì chạy `npm run db:types` để sinh lại kiểu dữ liệu.
Thêm hoặc đổi API thì chạy `npm run openapi` để sinh lại `openapi.json`, rồi cập nhật bản chép ở repo `meetdibs-web`.

## Đóng góp

Xem [CONTRIBUTING.md](CONTRIBUTING.md).
