# M Sync

Hộp tạm chuyển file / chữ giữa PC Windows và điện thoại Android (Z Fold 7) qua cùng wifi. Lấy về xong là tự xóa khỏi hộp. Tối đa 1 GB.

- `pc/` – app Windows (Electron): giữ hộp tạm, mở máy chủ trong wifi (cổng 47800, tìm máy qua UDP 47801)
- `android/` – app Android (Kotlin + giao diện web)
- Tải bản mới: [Releases](https://github.com/satthupc00/M-Sync/releases/latest)

Tăng `version` trong `pc/package.json` và sửa `release-notes.json` → GitHub Actions tự build và phát hành bản mới cho cả 2 app.

_Created by Mondiro_
