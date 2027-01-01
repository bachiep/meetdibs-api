# MeetDibs API

> Đặt phòng không trùng lịch — giữ chỗ đúng lúc, giải phóng phòng thông minh.

MeetDibs là nền tảng đặt phòng họp nội bộ, giải quyết hai vấn đề: đặt trùng phòng/thiết bị và phòng bị giữ nhưng không ai dùng.

Repo này là **backend**: API, database và migration. Giao diện ở repo [meetdibs-web](https://github.com/bachiep/meetdibs-web).

## Tính năng

Đã có:

- Đặt phòng kèm thiết bị, chặn đặt trùng ngay ở tầng cơ sở dữ liệu; sửa, hủy, đổi người tổ chức
- Tìm phòng trống và gợi ý phòng theo số người, thiết bị
- Mời người tham dự, phản hồi, gửi email kèm tệp lịch
- Nhận và trả phòng bằng mã QR, tự nhả phòng khi không ai đến
- Phân quyền quản trị viên, người đặt lịch, người tham dự
- Nhiều công ty dùng chung một hệ thống, dữ liệu tách riêng; mời nhân viên qua email

Chưa có: cập nhật trạng thái phòng theo thời gian thực, trợ lý đặt phòng, báo cáo.

## Công nghệ

| Thành phần | Lựa chọn | Lý do chính |
|---|---|---|
| Backend | NestJS (TypeScript) | Module và DI rõ ràng, cùng ngôn ngữ với frontend |
| Frontend | React + Vite | Ứng dụng tương tác sau đăng nhập, không cần SSR |
| Cơ sở dữ liệu | PostgreSQL 18 | `EXCLUDE` constraint chặn hai lịch chồng giờ |
| Email | SMTP, hàng đợi trong PostgreSQL | Thư chỉ gửi sau khi dữ liệu đã lưu; đổi nhà cung cấp chỉ đổi cấu hình |

## Kiến trúc

```mermaid
flowchart LR
  U[Trình duyệt] -->|HTTPS| N[Reverse proxy]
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
  identity/         Đăng nhập, phiên, công ty, người dùng, vai trò, nhật ký đổi quyền
  catalog/          Phòng, thiết bị, hướng dẫn, nội quy
  booking/          Tìm phòng, đặt phòng, lịch, đổi trạng thái phòng và thiết bị
  notification/     Gửi email trong hàng đợi, thử lại khi lỗi
  cli/              Lệnh chạy tay: migrate, tạo công ty, tạo người, đặt lại mật khẩu, dữ liệu mẫu, OpenAPI
  seed/             Dữ liệu mẫu
migrations/         Thay đổi database, đánh số tăng dần, chỉ thêm tệp mới
test/               Chia thư mục như src, chạy trên PostgreSQL thật
```

- Các module chỉ gọi một chiều: `booking` → `catalog` → `identity` → `platform`. ESLint chặn chiều ngược lại (`moduleUses` trong `eslint.config.js`).
- Module chỉ ghi vào bảng của mình. Module khác được đọc, hoặc gọi hàm của module sở hữu để ghi.
- Mỗi yêu cầu nói rõ công ty bằng header `Company-Id`. Controller nhận database của công ty đó qua `@CompanyDb()`; PostgreSQL chặn mọi dòng của công ty khác, nên câu truy vấn không phải tự lọc.
- Trong một module: `*.controller.ts` nhận yêu cầu và khai báo quyền; các tệp còn lại chứa quy tắc nghiệp vụ và câu truy vấn.

## Cách chạy

Cần Docker. Chép `.env.example` thành `.env`, thay các giá trị `change-me` (mật khẩu chỉ gồm chữ và số vì nằm trong URL).

### Chạy API bằng Docker

```sh
docker compose up -d --build --wait
docker compose exec api node dist/cli/create-admin.js
```

API ở http://localhost:3000. Lệnh thứ hai hỏi tên công ty và thông tin chủ công ty, chỉ cần chạy một lần. Thêm người vào công ty thì chạy `docker compose exec api node dist/cli/create-user.js`, trả lời câu hỏi tương tự. Người quên mật khẩu, hoặc bị khóa vì sai 100 lần liên tiếp, thì chạy `docker compose exec api node dist/cli/reset-password.js`.
Muốn dùng trên trình duyệt thì chạy tiếp repo `meetdibs-web`, rồi mở http://localhost:8080.

Muốn có sẵn phòng, người dùng và lịch họp giả để thử (không chạy được khi `NODE_ENV=production`):

```sh
docker compose exec api node dist/cli/seed.js
```

Dữ liệu mẫu có hai công ty: `admin@meetdibs.test` quản trị Sao Mai, `admin@benxanh.test` quản trị Bến Xanh, `nv02@meetdibs.test` làm ở cả hai. Mật khẩu chung của các tài khoản mẫu ở `src/seed/seed.ts`. Khi phát triển thì dùng `npm run db:seed`.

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

## Email

Đặt `SMTP_URL` và `MAIL_FROM` trong `.env`. Để trống cả hai thì API vẫn chạy nhưng không gửi thư: thông báo bị hủy chứ không dồn lại, lời mời vào công ty báo gửi không được. Khi phát triển, dùng một hộp thư giả ở máy.

## Triển khai

Push vào `main` thì CI build image ARM64 và đẩy lên `ghcr.io`, nhãn là mã commit. Hai repo triển khai riêng: đổi cả hai thì API trước, web sau.

Trên máy chủ cần Docker, một bản chép của repo này và một thư mục riêng chứa `.env` theo mẫu `.env.production.example`. Rồi chạy:

```sh
export MEETDIBS_DIR=<thư mục đó>
docker/deploy.sh api <mã commit>   # sao lưu, đọc thử bản sao lưu, migration, đổi image, kiểm tra
docker/deploy.sh web <mã commit>
docker/deploy.sh rollback          # về bản ngay trước
docker compose --env-file "$MEETDIBS_DIR/.env" --env-file "$MEETDIBS_DIR/current" -f compose.production.yaml exec api node dist/cli/create-admin.js
```

- Lỗi ở bước nào thì dừng ở bước đó và tự quay về image đang chạy trước đó. Không chạy ngược migration, nên migration mới phải chạy được với code liền trước.
- Muốn về bản cũ hơn thì chạy `deploy.sh` với mã commit của bản đó.
- Chỉ `web` mở cổng, và chỉ trong máy. Nginx của máy chủ phải tự đặt header `X-Real-IP`, ghi đè cái người dùng gửi, vì API đếm số lần sai mật khẩu theo địa chỉ này.
- Mỗi lần triển khai API đều sao lưu trước, xem mục dưới. Không gửi được bản ra ngoài thì báo rồi vẫn đi tiếp.
- Thử cả quy trình trên máy Linux có Docker: `docker/deploy-test.sh <image API> <image web>`.

## Sao lưu

`docker/backup.sh` lưu database vào `$MEETDIBS_DIR/backups`, đọc thử cả tệp, mã hóa bằng [age](https://github.com/FiloSottile/age) rồi gửi một bản ra nơi lưu dạng S3. Bản trong máy tự xóa sau 14 ngày. Máy chủ cần cài gói `age`.

- Đặt các biến `BACKUP_…` và `PING_BACKUP` theo `.env.production.example`. Chưa đặt `BACKUP_URL` thì chỉ có bản trong máy, và không báo là đã xong.
- Trên nơi lưu: khóa truy cập chỉ có quyền ghi, bật khóa tệp 14 ngày. Ai chiếm được máy chủ cũng không đọc và không xóa được bản đã gửi.
- `BACKUP_RECIPIENT` là khóa công khai. Khóa giải mã giữ ở hai nơi ngoài máy chủ; mất nó là mất mọi bản sao lưu.

Khôi phục, trên máy đang chạy hoặc máy mới đã `deploy.sh api`:

```sh
docker/restore.sh prepare <tệp .dump hoặc .dump.age>   # dựng vào database riêng, in số dòng từng bảng
docker/restore.sh switch                               # hỏi lại rồi mới đổi sang, giữ nguyên database cũ
```

- Với tệp `.age`, lệnh hỏi khóa giải mã và không lưu khóa lại.
- Phiên đăng nhập, mã đặt lại mật khẩu và lời mời cũ bị xóa hiệu lực, thư đang chờ bị hủy. Nếu không, thứ đã dùng hoặc đã thu hồi sẽ sống lại.
- Migration còn thiếu tự chạy. API không chạy được với dữ liệu đó thì tự quay về database trước.
- Phải làm tay: khóa lại người bị khóa sau lúc sao lưu, báo người dùng phần đã mất và mật khẩu quay về bản cũ.

Thử cả quy trình trên máy Linux có Docker, age, python3: `docker/backup-test.sh <image API>`.

## Cảnh báo

Máy chủ gửi tín hiệu tới ba địa chỉ của một dịch vụ canh như healthchecks.io, khai ở `PING_…` trong `.env`. Dịch vụ báo khi nhận tin lỗi, hoặc khi im lặng quá lâu.

| Tín hiệu | Lúc nào | Nghĩa là | Đặt ở dịch vụ canh: chu kỳ, chờ thêm |
|---|---|---|---|
| `PING_ALIVE` | Mỗi phút | Qua tên miền thật vẫn tới được API, API báo sẵn sàng | 1 phút, 5 phút |
| `PING_STATE` | Mỗi 5 phút | Ổ đĩa, bộ nhớ dưới 80%; thư không kẹt, không hỏng; ít lỗi 500; không có lượt đặt chồng giờ | 5 phút, 10 phút |
| `PING_BACKUP` | 02:00 mỗi đêm và mỗi lần triển khai API | Bản sao lưu đã nằm ở nơi lưu ngoài | 1 ngày, 2 giờ |

Cài lịch chạy, cần quyền root:

```sh
docker/timers.sh
systemctl daemon-reload
systemctl enable --now meetdibs-backup.timer meetdibs-alive.timer meetdibs-state.timer
```

Xem lỗi bằng `journalctl -u 'meetdibs-*'`. Thử bằng cách làm hỏng từng thứ: `docker/watch-test.sh <image API> <image web>`.

## Nâng cấp

### Từ bản một công ty lên bản nhiều công ty (migration `0009`)

Bản API trước đó không chạy được sau bước này, nên dừng API và sao lưu database trước. Mọi người phải đăng nhập lại một lần.

1. Thêm `PLATFORM_PASSWORD` và `PLATFORM_DATABASE_URL` vào `.env` (xem `.env.example`), mật khẩu chỉ gồm chữ và số.
2. Tạo tài khoản database mới bằng tài khoản `postgres`, thay `<mật khẩu>` bằng giá trị vừa đặt:

   ```sql
   CREATE ROLE meetdibs_platform LOGIN PASSWORD '<mật khẩu>';
   GRANT CONNECT ON DATABASE meetdibs TO meetdibs_platform;
   ```

3. Đặt `FIRST_OWNER_EMAIL` là email của quản trị viên sẽ làm chủ công ty rồi chạy migration. Thiếu hoặc sai người thì migration dừng, nói rõ lý do và không đổi gì.
4. Xóa `FIRST_OWNER_EMAIL` khỏi `.env`, mở lại API và chạy `docker/smoke-test.sh`.

Lỗi trong lúc chạy thì database tự trở về như cũ. Lỗi phát hiện sau đó thì khôi phục bản sao lưu.

## Đóng góp

Xem [CONTRIBUTING.md](CONTRIBUTING.md).
