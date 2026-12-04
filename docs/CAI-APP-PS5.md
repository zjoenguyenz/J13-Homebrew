# Cài app homebrew lên PS5 — không cần Debug Settings

Cách này đã chạy thật ngày 2026-12-04 với J13PS Homebrew (PPSA99421) trên PS5 13.60
của anh: ShadowMountPlus báo `installed game PPSA99421`, kết quả `0x00000000`.

## Nguyên lý

1. App homebrew là **một thư mục** (vd. `PPSA99421/` có `eboot.bin` và `sce_sys/`).
2. Chép nguyên thư mục vào **`/data/homebrew/<TITLE ID>/`** trên PS5 qua FTP.
3. **ShadowMountPlus** (đang có trong autoload của Payload Manager) thấy thư mục mới,
   đợi đến khi nó thôi thay đổi (khoảng 10 giây), rồi tự mount và đăng ký app ra
   màn hình chính.

Không cần Debug Settings, không cần đóng gói .pkg, không cần cắm USB.

## Cần có trên PS5

- Jailbreak như mọi lần (Payload Manager tự nạp).
- **ftpsrv** đang chạy (cổng 2121) và **ShadowMountPlus** đang chạy. Cả hai đều nằm trong
  autoload của anh.

## Cách cài (trên PC)

```
python install-ps5-app.py PPSA99421.zip
```

- Nhận file `.zip` từ bản build, hoặc chính thư mục app.
- Mặc định PS5 ở `192.168.68.66`, FTP cổng `2121`. Khác thì thêm `--ps5 <IP> --port <cổng>`.
- Script tự tìm Title ID, chép từng file, rồi đọc log của ShadowMountPlus
  (`/data/shadowmount/debug.log`) và báo đã cài xong hay có lỗi.

## Cập nhật app đã cài

1. **Đóng app trên PS5** (nút PS, đóng app).
2. Chạy lại đúng lệnh trên với bản mới.
3. Mở lại app.

Mỗi file được ghi ra tên tạm rồi mới đổi tên, nên cập nhật không bao giờ để lại app
ghi dở. App đã đăng ký rồi thì ShadowMountPlus không cần cài lại: thư mục được mount
nguyên trạng, mở lại là chạy bản mới.

## Gỡ app

Xoá trên màn hình PS5 như app thường, rồi xoá thư mục `/data/homebrew/<TITLE ID>/`
(qua FTP). Nếu chỉ xoá thư mục, ShadowMountPlus sẽ không mount nó nữa ở lần khởi động sau.

## Build app (tham khảo)

`tools/build-ps5-app.sh` build J13PS Homebrew trên Linux (máy ảo Claude trên PC anh,
hoặc WSL). Kết quả: `dist/PPSA99421.zip`. Script ghi rõ 6 chỗ sửa để build được
từ 2026-12-04: một số repo phụ thuộc của framework đã bị xoá khỏi GitHub, nên lấy từ
bản sao có **đúng commit / sha256** mà framework ghim sẵn (framework tự kiểm tra lại).

## Phạm vi

Cách này dành cho **app homebrew** (thư mục app như J13PS Homebrew). Không dùng để
cài game.
