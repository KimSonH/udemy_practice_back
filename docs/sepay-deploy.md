# Deploy: thanh toán chuyển khoản SePay (hướng A)

Áp dụng cho các commit ngày 2026-12-03:

| Repo | Commit | Nội dung |
|---|---|---|
| `udemy_practice_back` | `78164ad` | Bảng `payment_orders`, API đơn, webhook khớp đơn, API admin đối soát, sửa lỗi bảo mật thanh toán |
| `udemy_practice_front` | `bd5c57e` | Tab QR lấy đơn từ API, poll trạng thái |
| `udemy_practice_admin` | `ab980b4` | Trang `/payments` (SePay Payments) |

**Thứ tự bắt buộc: SePay → backend (migration trước) → front + admin → kiểm tra.**
Front gọi API mới, nên front lên trước backend thì tab QR báo lỗi tạo đơn.

---

## Bước 0. Cấu hình trên my.sepay.vn (làm một lần)

1. **Tài khoản ngân hàng:** liên kết tài khoản nhận tiền với SePay, rồi lấy **số tài khoản ảo (VA)** của nó. Website phải hiện số VA này, không phải số tài khoản chính.
2. **Mã thanh toán:** Cấu hình công ty → Cấu trúc mã thanh toán → thêm tiền tố **`UG`**, phần sau dài 6–10 ký tự, gồm chữ và số.
   (vn-travel giữ tiền tố của nó, hai website dùng chung một tài khoản ngân hàng.)
3. **Tạo webhook mới** (không sửa webhook của vn-travel):
   - URL: `https://<api-production>/payments/sepay/webhook`
   - Sự kiện: tiền vào
   - Kiểu xác thực: **API Key**. Tạo key ngẫu nhiên, ví dụ `openssl rand -hex 32`, rồi lưu lại để dùng ở Bước 1.
   - Lọc theo mã thanh toán `UG` (nếu SePay cho chọn), để tiền của vn-travel không đổ về đây.
     Đổi lại, giao dịch **quên ghi mã** sẽ không về backend này. Khi đó admin vẫn xử lý tay bằng nút "đã chuyển khoản" như trước.
4. Chưa bấm "Gửi thử" vội: backend chưa có key.

## Bước 1. Backend `udemy_practice_back`

1. **Sao lưu DB production:**
   ```bash
   pg_dump -Fc -h <host> -U <user> <db> > backup-before-sepay-$(date +%F).dump
   ```
2. **Thêm biến môi trường** trên server (các biến `SEPAY_*` cũ của cổng PG vẫn giữ nguyên, Joi vẫn bắt buộc chúng):
   ```
   USD_VND_RATE=26000                 # tỉ giá chốt vào đơn lúc tạo
   SEPAY_BANK_CODE=MSB
   SEPAY_BANK_ACCOUNT=04301010800418
   SEPAY_BANK_ACCOUNT_NAME=PHAM LE TOAN
   SEPAY_WEBHOOK_SECRET_KEY=<key ở Bước 0.3>
   ```
   Thiếu `SEPAY_BANK_CODE` hoặc `SEPAY_BANK_ACCOUNT`: app vẫn chạy, nhưng tạo đơn trả 503 "Bank transfer is not configured".
3. **Lấy code và build:**
   ```bash
   git pull origin develop      # hoặc nhánh deploy đang dùng
   npm ci
   ```
4. **Chạy migration trước khi khởi động bản mới:**
   ```bash
   npm run migration:run
   ```
   Migration `1786500020000-CreatePaymentOrders` chỉ **thêm** (bảng `payment_orders`, cột `tb_transactions.sepay_id` unique). Bản code cũ vẫn chạy được trên schema mới, nên chạy migration lúc app cũ đang chạy cũng không sao.
   Kiểm tra:
   ```sql
   SELECT name FROM migrations ORDER BY id DESC LIMIT 1;  -- CreatePaymentOrders1786500020000
   ```
5. **Khởi động lại** app (`npm run start:prod` hoặc cách server đang dùng).
6. **Kiểm tra nhanh:**
   ```bash
   # Sai key → 403, không ghi gì vào DB
   curl -i -X POST https://<api>/payments/sepay/webhook \
     -H 'Authorization: Apikey sai-key' -H 'Content-Type: application/json' -d '{}'
   ```
   Mở Swagger `https://<api>/api`: có nhóm **Admin Payments** và `POST /payments/orders/sepay`.

## Bước 2. Front `udemy_practice_front` (Vercel)

- Không có biến môi trường mới (dùng API URL sẵn có).
- Deploy nhánh như thường lệ (push / merge → Vercel tự build).
- Vào trang một khoá học trả phí bằng tài khoản thường → tab **QR Code**: phải thấy QR, số tiền VND, mã `UG…`, dòng "Đang chờ chuyển khoản…".

## Bước 3. Admin `udemy_practice_admin` (Vercel)

- Không có biến môi trường mới.
- Deploy như thường lệ. Sidebar có mục **SePay Payments** (`/payments`), mở ra không báo "Could not load".

## Bước 4. Kiểm tra trên production

1. Trên my.sepay.vn bấm **Gửi thử webhook**: nhật ký webhook phải ghi HTTP 200, body `{"success": true}`.
   (Giao dịch thử không có mã `UG` hợp lệ, nên chỉ được lưu lại và hiện ở mục "Unmatched transfers" của admin. Thế là đúng.)
2. **Một giao dịch thật:**
   - Dùng một tài khoản test, tạo đơn ở khoá học rẻ nhất.
   - Quét QR bằng app ngân hàng, giữ nguyên số tiền và nội dung.
   - Trong khoảng 10 giây, trang tự chuyển sang "Bạn đã sở hữu khoá học".
   - Admin → SePay Payments → tab **Paid** có đơn đó.
3. Xoá quyền khoá học của tài khoản test nếu cần (Admin → User Courses).

## Rollback

| Thành phần | Cách lùi |
|---|---|
| Front / admin | Vercel → Deployments → bản trước → **Instant Rollback** |
| Backend | Deploy lại commit trước `78164ad`. **Giữ nguyên migration**: bảng mới không ảnh hưởng code cũ. |
| Migration | Chỉ khi thật cần: `npm run migration:revert`. Lệnh này **xoá bảng `payment_orders`** (mất lịch sử đơn) và cột `sepay_id`. |
| Webhook | Tắt webhook `UG` trên my.sepay.vn: tiền vẫn về tài khoản, chỉ không tự mở khoá học. Admin xử lý tay như cũ. |

## Đã gặp khi deploy lần đầu (2026-12-03)

- **Phải dùng số tài khoản ảo (VA) mà SePay cấp**, không dùng số tài khoản chính. Chuyển vào số chính thì tiền vẫn về ngân hàng, nhưng SePay không thấy giao dịch nên không gửi webhook (lịch sử webhook ghi "Chưa gửi"). Đặt `SEPAY_BANK_ACCOUNT=<số VA>` và `SEPAY_BANK_CODE` theo ngân hàng của tài khoản đó (đang dùng VPBank).
- **Webhook bị 403 dù `.env` đúng:** `env_production` trong file pm2 `ecosystem.config.js` được ưu tiên hơn `.env`, và trong đó còn `SEPAY_WEBHOOK_SECRET_KEY` cũ. Chỉ để `NODE_ENV` trong file pm2, đặt `cwd: __dirname`, rồi chạy `pm2 delete` và `pm2 start ... --env production` (`restart` không bỏ được biến cũ).
- **`npm ci` báo EPERM** ở `@ngrok/ngrok`: tiến trình pm2 `Udemy-practice-ngrok` đang giữ file đó. Gói này không có trong `package.json`, nên `npm ci` sẽ gỡ nó. Dừng tiến trình ngrok trước khi cài, rồi cài lại gói hoặc chuyển sang chạy ngrok CLI.
- **Server chạy `dist/main.js`:** với bản sửa không có migration, phải chạy `npm run build` rồi `pm2 restart`. Chỉ `git pull` thì app vẫn chạy code cũ.
- **Đổi giá khoá học:** đơn đang chờ có số tiền khác giá mới sẽ tự đóng, rồi một đơn mới được tạo theo giá mới (từ commit `5f07463`).

## Sau khi lên

- Tỉ giá: đổi `USD_VND_RATE` rồi restart backend. Chỉ đơn tạo **sau đó** dùng tỉ giá mới, đơn cũ giữ nguyên số tiền.
- Đơn thiếu tiền hoặc trả sau hạn nằm ở Admin → SePay Payments → **Needs review**. Admin liên hệ người mua, rồi **Confirm** (nhận số đó) hoặc hoàn tiền ở ngân hàng.
- SePay gửi lại webhook tối đa 8 lần nếu backend lỗi. Nếu nhật ký webhook có lỗi 403 thì kiểm tra lại `SEPAY_WEBHOOK_SECRET_KEY`.
