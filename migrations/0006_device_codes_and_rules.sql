-- Asset codes start with the code of the kind: MC-001 is a projector. Every kind must have one,
-- so a kind added by hand before this migration stops it here instead of being given a guess.
ALTER TABLE equipment_types
  ADD COLUMN code  text CONSTRAINT equipment_types_code_key UNIQUE
                        CONSTRAINT equipment_types_code_check CHECK (code ~ '^[A-Z]{2,5}$'),
  -- How to use this kind of device. Plain text; null: nothing written yet.
  ADD COLUMN guide text CONSTRAINT equipment_types_guide_check CHECK (btrim(guide) <> '');
UPDATE equipment_types AS t
SET code = k.code
FROM (VALUES
  ('Máy chiếu', 'MC'), ('Màn hình TV', 'TV'), ('Loa hội nghị', 'LO'), ('Webcam', 'WC'), ('Bảng trắng', 'BT')
) AS k (name, code)
WHERE t.name = k.name;
ALTER TABLE equipment_types ALTER COLUMN code SET NOT NULL;

-- What the maker printed on the device, unlike asset_code, which the company sticks on it.
ALTER TABLE equipment
  ADD COLUMN brand         text CONSTRAINT equipment_brand_check CHECK (btrim(brand) <> ''),
  ADD COLUMN model         text CONSTRAINT equipment_model_check CHECK (btrim(model) <> ''),
  ADD COLUMN serial_number text CONSTRAINT equipment_serial_number_check CHECK (btrim(serial_number) <> '');
-- Two makers may use the same number. Devices without a brand count as one maker.
CREATE UNIQUE INDEX equipment_serial_number_key ON equipment (lower(brand), lower(serial_number))
  NULLS NOT DISTINCT WHERE serial_number IS NOT NULL;

-- One text for the whole company, one rule per line. The check keeps a second row out.
CREATE TABLE house_rules (
  id         integer PRIMARY KEY DEFAULT 1 CONSTRAINT house_rules_id_check CHECK (id = 1),
  content    text NOT NULL CONSTRAINT house_rules_content_check CHECK (btrim(content) <> ''),
  updated_by uuid REFERENCES users (id) ON DELETE RESTRICT, -- null: still the text below
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO house_rules (content) VALUES (concat_ws(E'\n',
  'Đặt phòng vừa số người, không giữ phòng dự phòng.',
  'Quét mã nhận phòng khi đến. Quá 15 phút không ai nhận, phòng tự trống.',
  'Kết thúc đúng giờ. Xong sớm thì trả phòng.',
  'Không cần phòng nữa thì hủy sớm.',
  'Lấy đúng thiết bị có mã ghi trong cuộc họp, dùng xong trả về chỗ cũ.',
  'Tắt thiết bị, lau bảng, mang rác ra khi rời phòng.',
  'Thiết bị hỏng thì báo quản trị viên, không tự sửa.'
));

GRANT SELECT, UPDATE ON house_rules TO meetdibs_app;
