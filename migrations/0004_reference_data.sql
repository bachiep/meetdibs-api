-- Production never loads sample data, and without these lists nobody could add a device or
-- cancel a meeting. Databases that already hold the sample lists keep their rows.
INSERT INTO equipment_types (name)
VALUES ('Máy chiếu'), ('Màn hình TV'), ('Loa hội nghị'), ('Webcam'), ('Bảng trắng')
ON CONFLICT (name) DO NOTHING;

INSERT INTO cancel_reasons (code, name)
VALUES
  ('CHANGED_PLAN', 'Thay đổi kế hoạch'),
  ('NOT_ENOUGH_PEOPLE', 'Không đủ người tham dự'),
  ('MOVED_ONLINE', 'Chuyển sang họp trực tuyến'),
  ('BOOKED_BY_MISTAKE', 'Đặt nhầm'),
  ('OTHER', 'Lý do khác')
ON CONFLICT (code) DO NOTHING;
