# Điều khiển PS5 qua PS5Upload từ script

Cách em dùng PS5Upload trên PC anh, viết lại thành script để anh (hoặc Claude) dùng lại.

## Nguyên lý

1. **PS5Upload chạy trên PC** và mở cổng điều khiển MCP ở `http://127.0.0.1:19113/mcp`.
   Cổng này chỉ nhận lệnh từ **chính PC đó**, nên các script phải chạy trên PC
   (WSL, Git Bash, hoặc Python của Windows), không chạy từ máy khác được.
2. Các script gửi lệnh JSON tới cổng đó. Tên lệnh và tham số lấy từ mã nguồn
   PS5Upload v13.1.2 (`engine/crates/ps5upload-engine/src/mcp/tools/`).
3. **Chép file thì không qua Remote Play**: đẩy thẳng bằng FTP (cổng 2121) vào
   `/data/...` hoặc `/mnt/usb0/...`, nhanh hơn nhiều (xem `tools/install-ps5-app.py`).

## Các file

| File | Việc |
| --- | --- |
| `ps5mcp.py` | Phần lõi: gọi lệnh MCP, chụp hình, bấm phím |
| `mcp.sh` | Gọi bất kỳ lệnh nào của PS5Upload |
| `frame.sh` | Chụp một khung hình màn hình PS5 qua Remote Play (`rp_frame`) ra file |
| `pki.py` | Cài một gói `.pkg` homebrew qua dịch vụ cài của PS5Upload (`install_pkg`), chờ đến khi xong |

Cần Python 3.8+. Không cần cài thêm thư viện.

## Dùng

```sh
./mcp.sh tools                      # liệt kê mọi lệnh PS5Upload có (hơn 120)
./mcp.sh rp_session                 # Remote Play có đang chạy không, console nào, session số mấy
./frame.sh                          # -> frame.jpg (rộng 1280 px)
./frame.sh man-hinh.png 0           # PNG cỡ gốc
./mcp.sh keys up up cross           # bấm lần lượt: lên, lên, X
./mcp.sh keys ps                    # nút PS
./mcp.sh keys options+r1            # hai nút cùng lúc
./mcp.sh payloads_send '{"console":"192.168.68.66","path":"/duong/dan/payload.elf"}'
python3 pki.py /data/pkg/App.pkg    # gói đã nằm trên PS5
python3 pki.py ~/Downloads/App.pkg  # gói trên PC (PS5Upload tự phục vụ cho PS5 tải)
```

Tên nút: `cross circle square triangle up down left right l1 r1 l3 r3 options create touchpad ps`.

Mỗi phím được giữ 100 ms, cách nhau 0,35 giây. Bấm xong thì chụp lại bằng `frame.sh`
để xem màn hình đã tới đâu: lệnh bấm chỉ báo "đã gửi", không báo game đã phản ứng.

Remote Play phải **đang chạy** trong PS5Upload (màn Play), hoặc bật bằng
`./mcp.sh rp_start '{"console":"192.168.68.66"}'`.

## Cài gói (pki.py)

- Tự nhận nguồn: đường dẫn trên PS5 (`/data/...`, `/mnt/usbN/...`), file trên PC, hoặc link https.
- Gọi `consoles_readiness` (PS5 sẵn sàng chưa), `install_pkg` (bắt đầu cài), rồi
  `install_wait` cho đến khi xong. Thất bại thì in lý do và gợi ý PS5Upload trả về.
- Mỗi PS5 chỉ cài một gói một lúc. Gói thứ hai sẽ bị từ chối, kèm mã job đang chạy.
- Dùng cho **gói homebrew (app)**. Không dùng để cài game.

## Đã kiểm tra

- Chạy với một **máy chủ MCP giả lập**, dựng theo đúng định dạng trả lời đọc từ mã
  PS5Upload: liệt kê lệnh, chụp hình ra file, chuỗi phím, cài gói từ PC và từ PS5,
  báo lỗi tên nút sai. Tất cả đều đúng.
- **Chưa chạy với PS5Upload thật trên PC anh**: máy ảo của Claude không gọi được
  `127.0.0.1:19113` của Windows. Lần đầu anh chạy `./mcp.sh tools` trên PC là kiểm tra luôn.

## Không có lại được

`release.sh` hôm qua: em không nhớ chính xác nó làm gì nên không viết lại. Anh nhớ
thì nói em.
