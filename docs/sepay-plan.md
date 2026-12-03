# Plan: tích hợp SePay cho toàn bộ website

Trạng thái: **chờ duyệt** (2026-11-20). Đã chốt: webhook ngân hàng (hướng A), cả 4 sản phẩm, dùng chung tài khoản đã liên kết SePay, thiếu tiền → admin, đơn hết hạn 24h. Chưa sửa code.

## 1. Hiện trạng (đã kiểm tra trong code)

| Sản phẩm | Nơi xử lý | Thanh toán hiện tại | Xác nhận |
|---|---|---|---|
| Khoá học của platform | `udemy_practice_back` `payments/` | VietQR (MSB 04301010800418) + PayPal.me | Khách bấm "đã trả" → email → admin bấm xác nhận tay |
| Tài khoản premium | `udemy_practice_back` `payments-premium/`, `user-premium/` | VietQR + PayPal.me | Giống trên (`/user-premiums/vietqr/confirm`) |
| Mua hộ khoá Udemy | **backend riêng** (`NEXT_PUBLIC_BUY_COURSE`), không có trong workspace | VietQR + PayPal.me, mã `transaction.code` | Ở backend riêng |
| License tool tải | **backend riêng** (`/download-tool/licenses`) | Chỉ ghi nhận đơn, không có bước trả tiền trong UI (`tool-payment-panel.tsx` không được dùng) | Tay |

SePay đã có sẵn một phần trong backend nhưng **chưa nối vào đâu**:

- `POST /payments/sepay/checkout` + `POST /payments/sepay/ipn`: SePay **Payment Gateway** (form redirect, IPN). Frontend không gọi.
  - IPN không kiểm tra số tiền / tiền tệ, chỉ đọc `userId-courseId` trong mã hoá đơn.
  - `IpnGuard` so sánh secret bằng `===` (không constant-time), khác với `WebhookGuard`.
- `POST /payments/sepay/webhook`: SePay **webhook biến động số dư ngân hàng** (header `Apikey`, guard đã an toàn). Chỉ lưu vào `tb_transaction`, **không đối chiếu với đơn nào**, không chống trùng theo `id` giao dịch SePay.
- Tỉ giá `26000` hard-code ở 4 chỗ (back `payments.service.ts`, front `buy-course-template.tsx`, `tool-store-constants.ts`, `email-client-param.tsx`).
- Không có bảng đơn hàng chung: đơn khoá học là `user_course(status=pending)`, đơn premium là `user_premium`. Không lưu số tiền thực trả.

## 2. Hướng tích hợp đề xuất

SePay có 2 sản phẩm, code hiện có cả hai:

- **A. Webhook ngân hàng (đề xuất làm trước).** Giữ nguyên QR chuyển khoản như bây giờ, nhưng tài khoản nhận được liên kết với SePay. Khi tiền vào, SePay gọi webhook với nội dung CK + số tiền → backend tự khớp mã đơn → mở khoá ngay, không cần admin. Rẻ, không cần đăng ký merchant, UI gần như giữ nguyên.
- **B. Cổng thanh toán SePay (PG).** Redirect sang trang SePay (QR, thẻ nội địa, Napas…), IPN báo kết quả. Cần hồ sơ merchant. Có thể thêm sau trên cùng bảng đơn hàng.

**Chốt lại (2026-12-03): giữ A.** Đã có merchant PG (đang dùng ở vn-travel), nhưng vn-travel cũng chỉ bật `BANK_TRANSFER` nên B không thêm gì so với A, và IPN URL của merchant đang thuộc vn-travel (chưa rõ có được nhiều IPN không). Chỉ làm B khi cần thẻ/Napas, và hỏi SePay về nhiều IPN URL trước; khi đó dùng lại code checkout/IPN của vn-travel.

PayPal giữ nguyên cho khách quốc tế (PRODUCT.md: hai thị trường ngang nhau).

## 3. Thiết kế (theo hướng A)

### 3.1 Bảng đơn hàng chung `payment_orders` (backend)

```
id, code (unique, vd "UG7K3P9Q"), user_id, product_type ('course' | 'premium'),
product_ref (course_id / premium plan id), amount_vnd (bigint), amount_usd (numeric),
fx_rate, gateway ('sepay_bank' | 'paypal' | 'manual'), status ('pending' | 'paid' |
'expired' | 'needs_review'), sepay_transaction_id (unique, null), paid_amount_vnd,
paid_at, expires_at, created_at
```

- Số tiền VND **chốt lúc tạo đơn** (snapshot `fx_rate`), không tính lại khi webhook về.
- Tỉ giá chuyển thành 1 env `USD_VND_RATE` (back) và lấy từ API cho front, bỏ 4 hằng số.
- Đơn khoá học / premium vẫn tạo `user_course` / `user_premium` như cũ khi đơn chuyển `paid`, nên các trang My Courses, admin hiện tại không phải đổi.
- Lợi ích phụ: có số tiền thực trả → doanh thu giảng viên hết là ước tính (làm ở vòng sau).

### 3.2 API

- `POST /payments/orders/sepay` (JWT): `{ productType, productRef }` → `{ code, amountVnd, qrUrl, bankInfo, expiresAt }`. Backend tự tính giá, client không gửi số tiền.
- `GET /payments/orders/:code` (JWT, chỉ chủ đơn): `{ status }` để front poll.
- `POST /payments/sepay/webhook` (giữ guard `Apikey`):
  1. Bỏ qua nếu `transferType !== 'in'`.
  2. Lưu `tb_transaction`, **unique theo `id` SePay** → SePay gửi lại thì trả 200, không xử lý lần 2.
  3. Tìm mã `UG[A-Z0-9]{6,}` trong `content` (ngân hàng hay chèn thêm chữ).
  4. Khớp đơn `pending`: đủ tiền → `paid` + tạo quyền truy cập (trong 1 transaction DB). Thiếu tiền / đơn hết hạn / không tìm thấy mã → `needs_review`, không mở khoá.
  5. Luôn trả `{"success": true}` 200 khi đã lưu, để SePay không retry vô hạn.

### 3.3 Frontend (`udemy_practice_front`)

- `vietqr.tsx`, `vietqr-premium.tsx`: lấy `code`/`amountVnd`/`qrUrl` từ API (sửa luôn lỗi amount đã format trong URL QR), poll `GET /payments/orders/:code` mỗi ~4s, hiện "Đã nhận thanh toán" rồi chuyển tới khoá học. Nút "Tôi đã chuyển khoản" giữ lại làm đường dự phòng (gửi email admin như cũ).
- Nhãn song ngữ en/vn cho các trạng thái chờ / đã nhận / sai số tiền / hết hạn.
- PayPal giữ nguyên.

### 3.4 Admin (`udemy_practice_admin`)

- Trang "Giao dịch SePay": danh sách `tb_transaction` chưa khớp + đơn `needs_review`, nút gán tay giao dịch ↔ đơn và xác nhận. Xác nhận tay hiện có vẫn giữ.

### 3.5 Dọn dẹp

- Sửa `IpnGuard` dùng so sánh constant-time như `WebhookGuard`; IPN (nếu làm hướng B) phải kiểm tra `order_amount` và `currency` khớp đơn.
- `payos.service.ts` là code chết → đề xuất xoá (hỏi trước).

### 3.6 Dùng chung tài khoản SePay với website khác (theo tài liệu SePay, 2026-11-20)

- **Webhook ngân hàng: làm được.** Một công ty tạo được nhiều webhook (không giới hạn cứng, khuyên < 20), mỗi webhook trỏ URL riêng và lọc theo **tiền tố mã thanh toán** hoặc **VA**. SePay hỗ trợ nhiều mã thanh toán cho từng website (từ 13/11/2024). → Website cũ giữ tiền tố của nó, website này dùng `UG`, chung một tài khoản ngân hàng.
  Nguồn: developer.sepay.vn/en/sepay-webhooks/xu-ly-loi, sepay.vn/blog/tinh-nang-moi-ho-tro-nhieu-ma-thanh-toan-…
- **Cổng thanh toán (PG): chưa xác nhận.** IPN URL cấu hình ở trang merchant (Payment Gateway → Configuration → IPN); tài liệu không nói một tài khoản có nhiều merchant / nhiều IPN URL được không → hỏi hỗ trợ SePay. Nếu chỉ có 1 IPN URL thì website đang giữ IPN phải chuyển tiếp đơn có tiền tố `UG` sang backend này.
- Yêu cầu webhook: trả HTTP 200/201 với body đúng `{"success": true}` trong 30 giây; retry tối đa 8 lần (~33 phút); chống trùng theo `id`.

### 3.7 Mua hộ Udemy + license tool (`server_user_udemy`, NestJS + Prisma)

- Mua hộ Udemy: đã có `transaction_udemy_download` (`totalAmount`, `isComplete`) và mã ngắn `encodeTransactionId` dùng làm nội dung CK; `finalizeOrder()` gửi link khoá học khi admin bấm duyệt. → Thêm cột `payment_code` (unique, tiền tố `UB`) + `paid_amount`, `paid_at`, `expires_at`, `needs_review`; webhook khớp mã thì gọi lại `finalizeOrder()` (không viết lại logic giao hàng).
- License tool: hiện chỉ ghi `download_tool_licenses` mà không có bước trả tiền. → Khi tạo license, tạo kèm đơn có mã `UB…` và số tiền (`TOOL_UNIT_PRICE_VND × quantity`, tính ở server), trả QR cho front; webhook khớp → `status = ACTIVE`, `purchasedAt`, `expiresAt`.
- Một endpoint webhook riêng `POST /api/v1/sepay/webhook` trong backend này, cùng luật: guard `Apikey` constant-time, bảng giao dịch unique theo `id` SePay, trả `{"success": true}`.

## 4. Các bước thực hiện

**Bước 0: cấu hình SePay (bạn làm trên my.sepay.vn)**
- Công ty → Cấu hình chung → Cấu trúc mã thanh toán: thêm 2 tiền tố mới `UG` (khoá học + premium) và `UB` (mua hộ Udemy + tool), giữ nguyên tiền tố của website cũ.
- Tạo 2 webhook, "Chỉ tiền vào", "Lọc theo mã thanh toán", xác thực API Key, bật tự retry khi lỗi server:
  - `UG` → `https://<api udemy_practice_back>/payments/sepay/webhook`
  - `UB` → `https://<api server_user_udemy>/api/v1/sepay/webhook`
- Gửi mình (qua `.env`, không gửi trong chat) API key của từng webhook.

**Bước 1: `udemy_practice_back`**: migration `payment_orders` + unique `tb_transaction.sepay_id`, API tạo đơn / xem trạng thái, webhook khớp đơn, env `USD_VND_RATE`, unit test (đủ tiền, thiếu tiền, trùng webhook, sai mã, hết hạn, gửi lại sau khi đã trả).
  - **✅ Xong cho khoá học (2026-12-03).** `payment_orders` + `tb_transactions.sepay_id` (migration `1786500020000`), `POST /payments/orders/sepay`, `GET /payments/orders/:code`, webhook khớp đơn trong `payment-orders.service.ts`, env `USD_VND_RATE` (mặc định 26000) + `SEPAY_BANK_CODE`/`SEPAY_BANK_ACCOUNT`/`SEPAY_BANK_ACCOUNT_NAME`. Test: `src/payments/test/payment-orders.spec.ts`; đã chạy thử end-to-end trên DB local.
  - **Premium chưa làm:** backend chưa tra được giá account theo `accountId` (giá ở dịch vụ `localhost:3304`). Cần endpoint giá từ dịch vụ đó trước.
  - Endpoint cổng PG cũ (`/sepay/checkout`, `/sepay/ipn`) giữ nguyên; `/sepay/checkout` giờ dùng `USD_VND_RATE` thay cho 26000.

**Bước 2: `udemy_practice_front`**: QR khoá học + premium lấy từ API, poll trạng thái, nhãn en/vn; nút "đã chuyển khoản" giữ làm dự phòng.
  - **✅ Xong cho khoá học (2026-12-03).** `src/components/vietqr.tsx` tạo đơn qua `/api/payment/sepay-order`, poll `/api/payment/sepay-order/[code]` mỗi 4s (chỉ khi tab đang mở), đủ tiền → toast + `router.refresh()`; thiếu tiền/trễ → báo chờ admin và ẩn QR (tránh trả hai lần); hết hạn → nút tạo mã mới. Nhãn ở namespace `sepay` trong `en.json`/`vn.json`. Đã thử trong browser local (đủ tiền, thiếu tiền, tiếng Việt).
  - Webhook phải trả đúng `{"success": true}` (không bọc envelope): controller dùng `@Res()` để bỏ qua `ResponseInterceptor`.
  - Premium vẫn dùng QR tĩnh cũ, chờ endpoint giá (xem Bước 1).

**Bước 3: `server_user_udemy`**: mục 3.7 + test.

**Bước 4: `udemy_practice_front`**: QR mua hộ Udemy + bật lại bước thanh toán cho tool (dùng `tool-payment-panel.tsx` đang bỏ không), bỏ tỉ giá cứng.

**Bước 5: `udemy_practice_admin`**: trang đối soát giao dịch SePay chưa khớp / `needs_review` (cho phía `udemy_practice_back`; phía `server_user_udemy` tạm xem qua link duyệt tay hiện có).
  - **✅ Xong (2026-12-03).** Backend `payments.admin.controller.ts`: `GET /admin/payments/orders?status=`, `GET /admin/payments/unmatched-transactions`, `POST /admin/payments/orders/:code/confirm` (body `sepayId` tuỳ chọn để gán giao dịch). Admin: trang `/payments` ("SePay Payments"). Đã thử trong browser local (xác nhận đơn thiếu tiền, gán giao dịch thiếu mã).
  - Chưa có: nút huỷ đơn `needs_review` (hoàn tiền làm ở ngân hàng, đơn vẫn nằm trong danh sách); giao dịch thứ hai của cùng một đơn vẫn hiện ở "Unmatched" sau khi xác nhận đơn.
  - Lưu ý: nếu webhook SePay lọc theo tiền tố `UG`, giao dịch quên ghi mã sẽ không về backend này, nên không hiện ở "Unmatched".

Các bước deploy lên production (Bước 1, 2, 5): xem [`sepay-deploy.md`](./sepay-deploy.md).

**Bước 6: thử nghiệm**: chạy local qua tunnel (ngrok đã có sẵn ở `server_user_udemy`), giả lập giao dịch trên SePay, rồi một giao dịch thật nhỏ trên production.

Mỗi bước là một commit riêng, theo từng repo.

## 5. Đã chốt (2026-11-20)

1. Hướng A: webhook ngân hàng. Cổng PG để sau.
2. Dùng chung tài khoản ngân hàng đã liên kết SePay với website khác; tách bằng tiền tố mã.
3. Cả 4 sản phẩm.
4. Chuyển thiếu tiền → `needs_review`, admin xử lý.
5. Đơn hết hạn sau 24 giờ; tiền về sau hạn → `needs_review`.

## 6. Còn mở

- Domain HTTPS của 2 backend trên production (để điền URL webhook).
- `payos.service.ts` và endpoint SePay PG (`/sepay/checkout`, `/sepay/ipn`) không dùng: giữ hay xoá?
