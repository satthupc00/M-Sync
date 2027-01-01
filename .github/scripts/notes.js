// Tạo nội dung bảng thông báo phát hành từ release-notes.json
const w = require('../../release-notes.json');
const sec = (t, a) => (a && a.length ? `### ${t}\n${a.map(x => `- ${x}`).join('\n')}\n\n` : '');
const d = (w.date || '').split('-').reverse().join('/');
process.stdout.write(
`## M Sync v${w.version} · ${d}

${sec('Mới', w.new)}${sec('Cải thiện', w.improved)}${sec('Sửa lỗi', w.fixed)}### Cài đặt
- **PC Windows:** tải \`MSync-Setup-${w.version}.exe\` rồi mở để cài. Đã cài rồi thì bấm nút kiểm tra cập nhật trong app.
- **Android (Z Fold 7):** tải \`MSync-${w.version}.apk\` trên điện thoại rồi mở để cài. Lần sau bấm nút cập nhật trong app.

_Created by Mondiro_
`);
